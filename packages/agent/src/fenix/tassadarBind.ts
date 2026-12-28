import { createHash } from "node:crypto"
import {
  FENIX_BIND_AST_TOKENS,
  FENIX_BIND_BYTES,
  FENIX_BIND_BYTES_PACK3,
  FENIX_BIND_DIFF_HUNKS,
  FENIX_BIND_INTS,
  FENIX_BIND_STRUCT,
  FENIX_EXEC_VM_VAL_MAX,
  type FenixBindKind,
  type FenixTargetCore,
  fenixNsValidateBindInt,
  fenixNsValidateBindSlice,
  fenixNsValidateBudgets,
  fenixNsValidateDiffHunkStep
} from "./fenixPolicy.ts"
import type { FenixCowfsWorkspace } from "./fenixCowfs.ts"

export const PSEC_TM_PROGRAM_MAX = 256
export const PSEC_TM_STACK_MAX = 32
export const PSEC_TM_LOCALS = 8
export const PSEC_TM_CELLS = 64
export const PSEC_TM_OUTPUTS = 64

export type FenixTrapKind =
  | "ok"
  | "disabled"
  | "out_of_fuel"
  | "mem_limit"
  | "call_limit"
  | "payload_limit"
  | "output_limit"
  | "stack_underflow"
  | "stack_overflow"
  | "arithmetic"
  | "address"
  | "branch"
  | "bad_opcode"
  | "fell"
  | "malformed"
  | "digest_mismatch"
  | "unknown_module"
  | "arity_mismatch"

export const TRAP_KIND_CODE: Record<FenixTrapKind, number> = {
  ok: 0,
  disabled: 1,
  out_of_fuel: 2,
  mem_limit: 3,
  call_limit: 4,
  payload_limit: 5,
  output_limit: 6,
  stack_underflow: 7,
  stack_overflow: 8,
  arithmetic: 9,
  address: 10,
  branch: 11,
  bad_opcode: 12,
  fell: 13,
  malformed: 14,
  digest_mismatch: 15,
  unknown_module: 16,
  arity_mismatch: 17
}

export interface FenixTrapSnapshot {
  readonly enabled: boolean
  readonly pc: number
  readonly last_op: number
  readonly stack_top: ReadonlyArray<number>
  readonly bind_spec_sha256: string
}

export interface FenixExecReceiptV1 {
  readonly schema: "fenix_exec_receipt.v1"
  readonly tier: "tier0a_exec_vm_v1" | "tier0a_wasm_exec_v1" | "tier1_wasi_pmw1"
  readonly pack_sha256: string
  readonly overlay_in_sha256: string
  readonly bind_spec_sha256: string
  readonly core_module_sha256: string
  readonly call_payload_sha256: string
  readonly exit_code: number
  readonly trap_kind: FenixTrapKind
  readonly fuel_used: number
  readonly exec_ms: number
  readonly overlay_out_sha256: string
  readonly vm_commit_sha256: string
  readonly trap_snapshot?: FenixTrapSnapshot
  readonly loss_mask: 0
}

export interface FenixBindProjection {
  readonly targetCore: FenixTargetCore
  readonly bindKind: FenixBindKind
  readonly cells: ReadonlyArray<number>
  readonly bindSpecSha256: string
  readonly canonicalBytes: Uint8Array
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex")
}

export function encodeBindProjection(
  targetCore: FenixTargetCore,
  bindKind: FenixBindKind,
  cells: ReadonlyArray<number>
): FenixBindProjection {
  const buf = Buffer.alloc(8 + cells.length * 4)
  buf.writeUInt32LE(targetCore >>> 0, 0)
  buf.writeUInt32LE(bindKind >>> 0, 4)
  for (let i = 0; i < cells.length; i++) {
    buf.writeInt32LE(cells[i]! | 0, 8 + i * 4)
  }
  return {
    targetCore,
    bindKind,
    cells: [...cells],
    bindSpecSha256: sha256Hex(buf),
    canonicalBytes: new Uint8Array(buf)
  }
}

export function bindBytes(
  data: Uint8Array,
  off: number,
  len: number,
  mode: "unpacked" | "packed3",
  targetCore: FenixTargetCore
): FenixBindProjection {
  const kind: FenixBindKind = mode === "packed3" ? FENIX_BIND_BYTES_PACK3 : FENIX_BIND_BYTES
  const status = fenixNsValidateBindSlice(targetCore, kind, off, len, data.byteLength)
  if (status !== "ok") {
    throw new Error(`bind_bytes rejected: ${status}`)
  }
  const cells: number[] = [len]
  if (mode === "unpacked") {
    for (let i = 0; i < len; i++) {
      cells.push(data[off + i]! & 0xff)
    }
  } else {
    for (let i = 0; i < len; i += 3) {
      const b0 = data[off + i]! & 0xff
      const b1 = i + 1 < len ? data[off + i + 1]! & 0xff : 0
      const b2 = i + 2 < len ? data[off + i + 2]! & 0xff : 0
      cells.push(b0 | (b1 << 8) | (b2 << 16))
    }
  }
  return encodeBindProjection(targetCore, kind, cells)
}

export interface FenixDiffHunk {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
}

export function extractDiffHunks(beforeText: string, afterText: string): FenixDiffHunk[] {
  if (beforeText === afterText) return []
  const oldLines = beforeText.length === 0 ? [] : beforeText.split("\n")
  const newLines = afterText.length === 0 ? [] : afterText.split("\n")
  const hunks: FenixDiffHunk[] = []
  let i = 0
  let j = 0
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      i++
      j++
      continue
    }
    const oldStart = i + 1
    const newStart = j + 1
    let oldCount = 0
    let newCount = 0
    while (i < oldLines.length || j < newLines.length) {
      if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
        break
      }
      if (i < oldLines.length && j < newLines.length) {
        // Advance both lines until resync
        let syncFound = false
        for (let look = 1; look <= 4; look++) {
          if (i + look < oldLines.length && oldLines[i + look] === newLines[j]) {
            oldCount += look
            i += look
            syncFound = true
            break
          }
          if (j + look < newLines.length && oldLines[i] === newLines[j + look]) {
            newCount += look
            j += look
            syncFound = true
            break
          }
        }
        if (!syncFound) {
          oldCount++
          newCount++
          i++
          j++
        }
      } else if (i < oldLines.length) {
        oldCount++
        i++
      } else {
        newCount++
        j++
      }
    }
    hunks.push({ oldStart, oldCount, newStart, newCount })
  }
  return hunks
}

export function bindDiffHunks(
  beforeText: string,
  afterText: string,
  targetCore: FenixTargetCore
): FenixBindProjection {
  const hunks = extractDiffHunks(beforeText, afterText)
  const status = fenixNsValidateBindSlice(
    targetCore,
    FENIX_BIND_DIFF_HUNKS,
    0,
    hunks.length,
    hunks.length
  )
  if (status !== "ok") {
    throw new Error(`bind_diff_hunks rejected: ${status}`)
  }
  const cells: number[] = [hunks.length]
  for (const h of hunks) {
    cells.push(h.oldStart, h.oldCount, h.newStart, h.newCount)
  }
  return encodeBindProjection(targetCore, FENIX_BIND_DIFF_HUNKS, cells)
}

export function bindInts(
  values: ReadonlyArray<number>,
  targetCore: FenixTargetCore
): FenixBindProjection {
  const status = fenixNsValidateBindSlice(
    targetCore,
    FENIX_BIND_INTS,
    0,
    values.length,
    values.length
  )
  if (status !== "ok") {
    throw new Error(`bind_ints rejected: ${status}`)
  }
  const cells: number[] = [values.length]
  for (const v of values) {
    const iv = fenixNsValidateBindInt(targetCore, v)
    if (iv !== "ok") throw new Error(`bind_ints value rejected: ${iv} (${v})`)
    cells.push(v)
  }
  return encodeBindProjection(targetCore, FENIX_BIND_INTS, cells)
}

/**
 * Lex delimiter & quote tokens matching `wasm-cartridge.coax` Core 0 (`oa.wasm.ast-delim-balance.v1`):
 * `(` = 1, `)` = -1, `[` = 2, `]` = -2, `{` = 3, `}` = -3, `"` = 4, `'` = 5.
 */
export function lexAstDelimTokens(source: string): number[] {
  const tokens: number[] = []
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!
    if (ch === "(") tokens.push(1)
    else if (ch === ")") tokens.push(-1)
    else if (ch === "[") tokens.push(2)
    else if (ch === "]") tokens.push(-2)
    else if (ch === "{") tokens.push(3)
    else if (ch === "}") tokens.push(-3)
    else if (ch === "\"") tokens.push(4)
    else if (ch === "'") tokens.push(5)
  }
  return tokens
}

export function bindAstTokens(
  source: string,
  targetCore: FenixTargetCore
): FenixBindProjection {
  const tokens = lexAstDelimTokens(source)
  const status = fenixNsValidateBindSlice(
    targetCore,
    FENIX_BIND_AST_TOKENS,
    0,
    tokens.length,
    tokens.length
  )
  if (status !== "ok") {
    throw new Error(`bind_ast_tokens rejected: ${status}`)
  }
  return encodeBindProjection(targetCore, FENIX_BIND_AST_TOKENS, [tokens.length, ...tokens])
}

export interface FenixStructFieldSpec {
  readonly size: number
  readonly align: number
}

export function bindStructLayout(
  fields: ReadonlyArray<FenixStructFieldSpec>,
  targetCore: FenixTargetCore
): FenixBindProjection {
  const status = fenixNsValidateBindSlice(
    targetCore,
    FENIX_BIND_STRUCT,
    0,
    fields.length,
    fields.length
  )
  if (status !== "ok") {
    throw new Error(`bind_struct_layout rejected: ${status}`)
  }
  const cells: number[] = [fields.length]
  for (const f of fields) {
    if (
      fenixNsValidateBindInt(targetCore, f.size) !== "ok" ||
      fenixNsValidateBindInt(targetCore, f.align) !== "ok" ||
      f.size <= 0 ||
      f.align <= 0
    ) {
      throw new Error(`bind_struct_layout invalid field (${f.size}, ${f.align})`)
    }
    cells.push(f.size, f.align)
  }
  return encodeBindProjection(targetCore, FENIX_BIND_STRUCT, cells)
}

interface ParsedOp {
  readonly code: number
  readonly arg: number
}

const OPCODE_TABLE: Record<string, number> = {
  push: 0,
  get: 1,
  set: 2,
  add: 3,
  sub: 4,
  mul: 5,
  load: 6,
  store: 7,
  brif: 8,
  out: 9,
  ret: 10
}

export function parseExecVmProgram(body: string): { ops: ParsedOp[]; bytecode: Uint8Array } | null {
  const trimmed = body.trim()
  if (!trimmed) return null
  const ops: ParsedOp[] = []
  if (trimmed.toLowerCase().startsWith("hex:")) {
    const hex = trimmed.slice(4).replace(/\s+/g, "")
    if (hex.length === 0 || hex.length % 10 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null
    const count = hex.length / 10
    if (count > PSEC_TM_PROGRAM_MAX) return null
    const raw = Buffer.from(hex, "hex")
    for (let i = 0; i < count; i++) {
      ops.push({ code: raw[i * 5]!, arg: raw.readInt32LE(i * 5 + 1) })
    }
  } else {
    const tokens = trimmed.split(/[\s;,]+/).filter(Boolean)
    let i = 0
    while (i < tokens.length) {
      if (ops.length >= PSEC_TM_PROGRAM_MAX) return null
      const name = tokens[i]!.toLowerCase()
      const code = OPCODE_TABLE[name]
      if (code === undefined) return null
      i++
      let arg = 0
      if (code === 0 || code === 1 || code === 2 || code === 8) {
        if (i >= tokens.length) return null
        if (!/^[+-]?\d+$/.test(tokens[i]!)) return null
        const parsed = Number.parseInt(tokens[i]!, 10)
        if (!Number.isSafeInteger(parsed)) return null
        arg = parsed
        i++
      }
      ops.push({ code, arg })
    }
  }
  if (ops.length < 1) return null
  const bc = Buffer.alloc(ops.length * 5)
  for (let i = 0; i < ops.length; i++) {
    bc[i * 5] = ops[i]!.code & 0xff
    bc.writeInt32LE(ops[i]!.arg | 0, i * 5 + 1)
  }
  return { ops, bytecode: new Uint8Array(bc) }
}

export function computeVmCommitSha256(
  bytecode: Uint8Array,
  stdinBytes: Uint8Array,
  stdoutBytes: Uint8Array,
  exitCode: number,
  fuelUsed: number
): string {
  const hash = createHash("sha256")
  if (bytecode.byteLength > 0) hash.update(bytecode)
  if (stdinBytes.byteLength > 0) hash.update(stdinBytes)
  if (stdoutBytes.byteLength > 0) hash.update(stdoutBytes)
  const tail = Buffer.alloc(12)
  tail.writeUInt32LE(exitCode >>> 0, 0)
  tail.writeBigUInt64LE(BigInt(Math.max(0, fuelUsed)), 4)
  hash.update(tail)
  return hash.digest("hex")
}

export interface FenixTassadarEvalOptions {
  readonly fuelMax?: number
  readonly initFuel?: number
  readonly initMs?: number
  readonly callMs?: number
  readonly dumpOnTrap?: boolean
  readonly workspace?: FenixCowfsWorkspace
  readonly branchId?: string
  readonly commitArtifactCallId?: string
}

export interface FenixTassadarEvalOutcome {
  readonly ok: boolean
  readonly stdout: string
  readonly outputs: ReadonlyArray<number>
  readonly resultXml: string
  readonly receipt: FenixExecReceiptV1
}

export function evalExecVmWithBind(
  program: string,
  projection?: FenixBindProjection,
  opts: FenixTassadarEvalOptions = {}
): FenixTassadarEvalOutcome {
  const t0 = performance.now()
  const fuelMax = opts.fuelMax ?? 4096
  const initFuel = opts.initFuel ?? 0
  const initMs = opts.initMs ?? 0
  const callMs = opts.callMs ?? 250
  const dumpOnTrap = opts.dumpOnTrap ?? false

  const packSha = opts.workspace?.packSha256 ?? sha256Hex(new Uint8Array(0))
  const overlaySha = opts.workspace?.overlaySha256(opts.branchId) ?? sha256Hex(new Uint8Array(0))
  const bindSpecSha = projection?.bindSpecSha256 ?? sha256Hex(new Uint8Array(0))
  const callBytes = Buffer.from(program, "utf8")
  const callSha = sha256Hex(callBytes)

  let trap: FenixTrapKind = "ok"
  let fuelUsed = 0
  let outputs: number[] = []
  let bytecode: Uint8Array = new Uint8Array(0)
  let coreSha = sha256Hex(callBytes)
  let lastPc = 0
  let lastOp = 0
  let stackTop: number[] = []

  if (fenixNsValidateBudgets(initMs, callMs, initFuel, fuelMax) !== "ok") {
    trap = "out_of_fuel"
  } else {
    const parsed = parseExecVmProgram(program)
    if (!parsed) {
      trap = "malformed"
    } else {
      bytecode = parsed.bytecode
      coreSha = sha256Hex(bytecode)
      const ops = parsed.ops
      for (const op of ops) {
        if (op.code > 10) {
          trap = "bad_opcode"
          break
        }
        if (op.code === 0 && (op.arg < -FENIX_EXEC_VM_VAL_MAX || op.arg > FENIX_EXEC_VM_VAL_MAX)) {
          trap = "malformed"
          break
        }
        if ((op.code === 1 || op.code === 2) && (op.arg < 0 || op.arg >= PSEC_TM_LOCALS)) {
          trap = "malformed"
          break
        }
        if (op.code === 8 && (op.arg < 0 || op.arg >= ops.length)) {
          trap = "branch"
          break
        }
      }

      if (trap === "ok") {
        const cells = new Array<number>(PSEC_TM_CELLS).fill(0)
        if (projection) {
          if (projection.cells.length > PSEC_TM_CELLS) {
            trap = "mem_limit"
          } else {
            for (let i = 0; i < projection.cells.length; i++) {
              const v = projection.cells[i]!
              if (v < -FENIX_EXEC_VM_VAL_MAX || v > FENIX_EXEC_VM_VAL_MAX) {
                trap = "malformed"
                break
              }
              cells[i] = v
            }
          }
        }

        if (trap === "ok") {
          const stack = new Array<number>(PSEC_TM_STACK_MAX).fill(0)
          const locals = new Array<number>(PSEC_TM_LOCALS).fill(0)
          const stageOut: number[] = []
          let depth = 0
          let ip = 0
          let steps = 0

          while (true) {
            if (ip === ops.length) {
              trap = "fell"
              lastPc = ip
              break
            }
            if (steps >= fuelMax) {
              trap = "out_of_fuel"
              lastPc = ip
              break
            }
            const op = ops[ip]!
            lastPc = ip
            lastOp = op.code
            const need =
              op.code === 3 || op.code === 4 || op.code === 5 || op.code === 7
                ? 2
                : op.code === 2 || op.code === 6 || op.code === 8 || op.code === 9
                  ? 1
                  : 0
            if (depth < need) {
              trap = "stack_underflow"
              break
            }
            const pushes = op.code === 0 || op.code === 1
            if (pushes && depth >= PSEC_TM_STACK_MAX) {
              trap = "stack_overflow"
              break
            }
            let nextIp = ip + 1
            if (op.code === 0) {
              stack[depth++] = op.arg
            } else if (op.code === 1) {
              stack[depth++] = locals[op.arg]!
            } else if (op.code === 2) {
              locals[op.arg] = stack[--depth]!
            } else if (op.code === 3 || op.code === 4 || op.code === 5) {
              const a = stack[depth - 2]!
              const b = stack[depth - 1]!
              const v = op.code === 3 ? a + b : op.code === 4 ? a - b : a * b
              if (v < -FENIX_EXEC_VM_VAL_MAX || v > FENIX_EXEC_VM_VAL_MAX) {
                trap = "arithmetic"
                break
              }
              stack[depth - 2] = v
              depth -= 1
            } else if (op.code === 6) {
              const addr = stack[depth - 1]!
              if (addr < 0 || addr >= PSEC_TM_CELLS) {
                trap = "address"
                break
              }
              stack[depth - 1] = cells[addr]!
            } else if (op.code === 7) {
              const addr = stack[depth - 2]!
              const val = stack[depth - 1]!
              if (addr < 0 || addr >= PSEC_TM_CELLS) {
                trap = "address"
                break
              }
              cells[addr] = val
              depth -= 2
            } else if (op.code === 8) {
              const cond = stack[--depth]!
              if (cond !== 0) nextIp = op.arg
            } else if (op.code === 9) {
              if (stageOut.length >= PSEC_TM_OUTPUTS) {
                trap = "output_limit"
                break
              }
              stageOut.push(stack[--depth]!)
            } else {
              steps++
              break
            }
            steps++
            ip = nextIp
          }

          fuelUsed = steps
          if (trap === "ok") {
            outputs = stageOut
          } else if (dumpOnTrap) {
            const topCount = Math.min(8, depth)
            stackTop = []
            for (let k = 0; k < topCount; k++) {
              stackTop.push(stack[depth - 1 - k]!)
            }
          }
        }
      }
    }
  }

  const exitCode = TRAP_KIND_CODE[trap]
  const stdout = trap === "ok" ? outputs.join(",") : ""
  const stdinBytes = projection
    ? Buffer.concat([callBytes, Buffer.from(projection.canonicalBytes)])
    : callBytes
  const vmCommitSha = computeVmCommitSha256(
    bytecode.byteLength > 0 ? bytecode : Buffer.from(coreSha, "hex"),
    stdinBytes,
    Buffer.from(stdout, "utf8"),
    exitCode,
    fuelUsed
  )
  const resultXml = `<exec_result status="${trap}" fuel="${fuelUsed}" exit_code="${exitCode}">${stdout}</exec_result>`
  const execMs = Math.max(0, performance.now() - t0)

  let overlayOutSha = overlaySha
  if (
    trap === "ok" &&
    opts.workspace &&
    opts.commitArtifactCallId &&
    /^[a-zA-Z0-9._-]{1,64}$/.test(opts.commitArtifactCallId)
  ) {
    opts.workspace.writeFile(
      `.fenix/artifacts/${opts.commitArtifactCallId}.json`,
      JSON.stringify({
        schema: "fenix_exec_artifact.v1",
        tier: "tier0a_exec_vm_v1",
        outputs,
        stdout,
        vm_commit_sha256: vmCommitSha
      }),
      opts.branchId
    )
    overlayOutSha = opts.workspace.overlaySha256(opts.branchId)
  }

  const receipt: FenixExecReceiptV1 = {
    schema: "fenix_exec_receipt.v1",
    tier: "tier0a_exec_vm_v1",
    pack_sha256: packSha,
    overlay_in_sha256: overlaySha,
    bind_spec_sha256: bindSpecSha,
    core_module_sha256: coreSha,
    call_payload_sha256: callSha,
    exit_code: exitCode,
    trap_kind: trap,
    fuel_used: fuelUsed,
    exec_ms: execMs,
    overlay_out_sha256: overlayOutSha,
    vm_commit_sha256: vmCommitSha,
    ...(dumpOnTrap && trap !== "ok"
      ? {
          trap_snapshot: {
            enabled: true,
            pc: lastPc,
            last_op: lastOp,
            stack_top: stackTop,
            bind_spec_sha256: bindSpecSha
          }
        }
      : {}),
    loss_mask: 0
  }

  return { ok: trap === "ok", stdout, outputs, resultXml, receipt }
}

export type ClassEWasmCoreId =
  | "oa.wasm.ast-delim-balance.v1"
  | "oa.wasm.secret-entropy-luhn.v1"
  | "oa.wasm.conservation-check.v1"
  | "oa.wasm.diff-hunk-offsets.v1"

export const CLASS_E_WASM_CORE_IDS: ReadonlyArray<ClassEWasmCoreId> = [
  "oa.wasm.ast-delim-balance.v1",
  "oa.wasm.secret-entropy-luhn.v1",
  "oa.wasm.conservation-check.v1",
  "oa.wasm.diff-hunk-offsets.v1"
]

/**
 * Exact 1:1 evaluator for the 4 Class-E Wasm verifiers from
 * `vendor/psionic/psionic/lib/wasm-cartridge.coax` + `runtime/local/fenix/fenix-wasm-cartridge.coax`:
 *   0: `oa.wasm.ast-delim-balance.v1`
 *   1: `oa.wasm.secret-entropy-luhn.v1`
 *   2: `oa.wasm.conservation-check.v1`
 *   3: `oa.wasm.diff-hunk-offsets.v1`
 */
export function evalClassEWasmCore(
  coreId: ClassEWasmCoreId,
  projection: FenixBindProjection,
  params: ReadonlyArray<number> = [],
  opts: FenixTassadarEvalOptions = {}
): FenixTassadarEvalOutcome {
  const t0 = performance.now()
  const packSha = opts.workspace?.packSha256 ?? sha256Hex(new Uint8Array(0))
  const overlaySha = opts.workspace?.overlaySha256(opts.branchId) ?? sha256Hex(new Uint8Array(0))
  const coreBytes = Buffer.from(coreId, "utf8")
  const coreSha = sha256Hex(coreBytes)

  const i32Params = params.map((p) => p | 0)
  const paramBuf = Buffer.alloc(i32Params.length * 4)
  for (let i = 0; i < i32Params.length; i++) {
    paramBuf.writeInt32LE(i32Params[i]!, i * 4)
  }
  const callPayload = Buffer.concat([coreBytes, Buffer.from(":", "utf8"), paramBuf])
  const callSha = sha256Hex(callPayload)

  let trap: FenixTrapKind = "ok"
  let resultVal = 0
  let fuelUsed = 1

  if (coreId === "oa.wasm.ast-delim-balance.v1") {
    // Matches WC_DELIM_RAW_OPS in wasm-cartridge.coax
    const len = (projection.cells[0] ?? 0) | 0
    const flags = i32Params[0] ?? 0
    if (len < 0 || len > 48 || flags < 0 || (flags & 1) !== 0 || projection.cells.length < len + 1) {
      resultVal = 0
      fuelUsed = 8
    } else {
      const stack: number[] = []
      let quote = 0
      let bad = 0
      for (let i = 0; i < len; i++) {
        const tok = projection.cells[1 + i]! | 0
        fuelUsed += 6
        if (quote !== 0) {
          if (tok === quote) quote = 0
        } else if (tok === 4 || tok === 5) {
          quote = tok
        } else if (tok >= 1 && tok <= 3) {
          stack.push(tok)
        } else if (tok >= -3 && tok <= -1) {
          if (stack.length === 0) {
            bad = 1
          } else {
            const top = stack.pop()!
            if (((top + tok) | 0) !== 0) bad = 1
          }
        }
      }
      resultVal = bad === 0 && stack.length === 0 && quote === 0 ? 1 : 0
    }
  } else if (coreId === "oa.wasm.secret-entropy-luhn.v1") {
    // Matches WC_LUHN_RAW_OPS in wasm-cartridge.coax
    const len = (projection.cells[0] ?? 0) | 0
    const minTransitions = i32Params[0] ?? 1
    if (len < 8 || len > 32 || minTransitions < 1 || projection.cells.length < len + 1) {
      resultVal = 0
      fuelUsed = 8
    } else {
      let sum = 0
      let transitions = 0
      let bad = 0
      let prev = 0
      for (let i = 0; i < len; i++) {
        let d = projection.cells[1 + i]! | 0
        fuelUsed += 8
        if (d < 0 || d > 9) {
          bad = 1
        } else {
          if (i > 0 && d !== prev) transitions = (transitions + 1) | 0
          prev = d
          if (((len - 1 - i) & 1) !== 0) {
            d = Math.imul(d, 2)
            if (d > 9) d = (d - 9) | 0
          }
          sum = (sum + d) | 0
        }
      }
      resultVal = bad === 0 && sum % 10 === 0 && transitions >= minTransitions ? 1 : 0
    }
  } else if (coreId === "oa.wasm.conservation-check.v1") {
    // Matches WC_CONSERVATION_RAW_OPS in wasm-cartridge.coax: (a0=in, a1=out, a2=change, a3=fee, a4=max_fee_bps)
    const vals = (
      projection.cells.length >= 6 ? projection.cells.slice(1, 6) : i32Params.slice(0, 5)
    ).map((x) => x | 0)
    if (vals.length < 5) {
      trap = "arity_mismatch"
      fuelUsed = 4
    } else {
      const [a0, a1, a2, a3, a4] = vals as [number, number, number, number, number]
      fuelUsed = 24
      if (a0 <= 0 || a1 < 0 || a2 < 0 || a3 < 0 || a4 < 0 || a4 > 10000) {
        resultVal = 0
      } else if (a1 > a0) {
        resultVal = 0
      } else {
        const rem = (a0 - a1) | 0
        if (rem < a2 || ((rem - a2) | 0) !== a3) {
          resultVal = 0
        } else {
          const maxFee =
            (Math.imul(Math.trunc(a0 / 10000) | 0, a4) +
              (Math.trunc(Math.imul(a0 % 10000, a4) / 10000) | 0)) |
            0
          resultVal = a3 <= maxFee ? 1 : 0
        }
      }
    }
  } else if (coreId === "oa.wasm.diff-hunk-offsets.v1") {
    // Matches FENIX_WC_DIFF_HUNK_RAW_OPS in runtime/local/fenix/fenix-wasm-cartridge.coax
    const nHunks = (projection.cells[0] ?? -1) | 0
    const queryLine = i32Params[0] ?? 0
    if (
      nHunks < 0 ||
      nHunks > 63 ||
      queryLine < 0 ||
      projection.cells.length < 1 + nHunks * 4
    ) {
      resultVal = 0
      fuelUsed = 8
    } else {
      fuelUsed = 1 + nHunks * 8
      let minNextOldStart = 1
      let runningDelta = 0
      let queryDelta = 0
      let bad = 0
      for (let h = 0; h < nHunks; h++) {
        const os = projection.cells[1 + h * 4]! | 0
        const oc = projection.cells[2 + h * 4]! | 0
        const ns = projection.cells[3 + h * 4]! | 0
        const nc = projection.cells[4 + h * 4]! | 0
        if (fenixNsValidateDiffHunkStep(os, oc, ns, nc, minNextOldStart, runningDelta) !== "ok") {
          bad = 1
        } else {
          if (queryLine > 0 && queryLine >= os) {
            if (queryLine >= os + oc) {
              queryDelta += nc - oc
            } else if (nc === 0) {
              bad = 1
            } else {
              queryDelta = os + runningDelta - queryLine
            }
          }
          runningDelta += nc - oc
          minNextOldStart = os + (oc > 0 ? oc : 1)
        }
      }
      resultVal = bad !== 0 ? 0 : queryLine === 0 ? 1 : (queryLine + queryDelta) | 0
    }
  } else {
    trap = "unknown_module"
  }

  const exitCode = TRAP_KIND_CODE[trap]
  const stdout = trap === "ok" ? String(resultVal) : ""
  const outputs = trap === "ok" ? [resultVal] : []
  const stdinBytes = Buffer.concat([callPayload, Buffer.from(projection.canonicalBytes)])
  const vmCommitSha = computeVmCommitSha256(
    coreBytes,
    stdinBytes,
    Buffer.from(stdout, "utf8"),
    exitCode,
    fuelUsed
  )
  const resultXml = `<exec_result status="${trap}" fuel="${fuelUsed}" exit_code="${exitCode}">${stdout}</exec_result>`
  const execMs = Math.max(0, performance.now() - t0)

  let overlayOutSha = overlaySha
  if (
    trap === "ok" &&
    opts.workspace &&
    opts.commitArtifactCallId &&
    /^[a-zA-Z0-9._-]{1,64}$/.test(opts.commitArtifactCallId)
  ) {
    opts.workspace.writeFile(
      `.fenix/artifacts/${opts.commitArtifactCallId}.json`,
      JSON.stringify({
        schema: "fenix_exec_artifact.v1",
        tier: "tier0a_wasm_exec_v1",
        outputs,
        stdout,
        vm_commit_sha256: vmCommitSha
      }),
      opts.branchId
    )
    overlayOutSha = opts.workspace.overlaySha256(opts.branchId)
  }

  const receipt: FenixExecReceiptV1 = {
    schema: "fenix_exec_receipt.v1",
    tier: "tier0a_wasm_exec_v1",
    pack_sha256: packSha,
    overlay_in_sha256: overlaySha,
    bind_spec_sha256: projection.bindSpecSha256,
    core_module_sha256: coreSha,
    call_payload_sha256: callSha,
    exit_code: exitCode,
    trap_kind: trap,
    fuel_used: fuelUsed,
    exec_ms: execMs,
    overlay_out_sha256: overlayOutSha,
    vm_commit_sha256: vmCommitSha,
    ...(opts.dumpOnTrap && trap !== "ok"
      ? {
          trap_snapshot: {
            enabled: true,
            pc: 0,
            last_op: 0,
            stack_top: [],
            bind_spec_sha256: projection.bindSpecSha256
          }
        }
      : {}),
    loss_mask: 0
  }

  return {
    ok: trap === "ok",
    stdout,
    outputs,
    resultXml,
    receipt
  }
}
