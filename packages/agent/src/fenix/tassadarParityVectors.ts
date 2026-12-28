import {
  FENIX_BIND_DIFF_HUNKS,
  FENIX_CORE_EXEC_VM_V1,
  FENIX_CORE_WASM_EXEC_V1
} from "./fenixPolicy.ts"
import {
  type ClassEWasmCoreId,
  type FenixBindProjection,
  type FenixStructFieldSpec,
  bindAstTokens,
  bindBytes,
  bindDiffHunks,
  bindInts,
  bindStructLayout,
  encodeBindProjection,
  evalClassEWasmCore,
  evalExecVmWithBind
} from "./tassadarBind.ts"

export interface TassadarParityVector {
  readonly id: string
  readonly kind: "exec_vm" | "wasm_core"
  readonly coreId?: ClassEWasmCoreId
  readonly program?: string
  readonly params?: ReadonlyArray<number>
  readonly bindKind:
    | "none"
    | "bind_bytes"
    | "bind_bytes_packed3"
    | "bind_diff_hunks"
    | "bind_ints"
    | "bind_ast_tokens"
    | "bind_struct_layout"
  readonly targetCore: 0 | 1
  readonly bytesHex?: string
  readonly off?: number
  readonly len?: number
  readonly beforeText?: string
  readonly afterText?: string
  readonly hunkQuads?: ReadonlyArray<number>
  readonly ints?: ReadonlyArray<number>
  readonly sourceText?: string
  readonly structFields?: ReadonlyArray<FenixStructFieldSpec>
  readonly fuelMax?: number
  readonly dumpOnTrap?: boolean
}

export interface TassadarParityExpected {
  readonly id: string
  readonly ok: boolean
  readonly exitCode: number
  readonly trapKind: string
  readonly fuelUsed: number
  readonly stdout: string
  readonly bindSpecSha256: string
  readonly vmCommitSha256: string
  readonly lossMask: 0
  readonly trapPc?: number
  readonly trapLastOp?: number
}

/**
 * 60 canonical cross-platform `/bind` + `exec-vm-v1` + 3 Class-E Wasm parity vectors
 * verified bit-for-bit across Node/TS, macOS Desktop (Swift+C11), and iOS Simulator (XCTest).
 */
export const TASSADAR_PARITY_VECTORS: ReadonlyArray<TassadarParityVector> = [
  // --- 1..10: Inline exec-vm-v1 arithmetic, locals, memory, branches & traps ---
  { id: "ev-01-add", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 12; push 30; add; out; ret" },
  { id: "ev-02-sub", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 100; push 58; sub; out; ret" },
  { id: "ev-03-mul", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 7; push 6; mul; out; ret" },
  { id: "ev-04-locals", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 9; set 0; get 0; get 0; mul; out; ret" },
  { id: "ev-05-mem-rw", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 4; push 1234; store; push 4; load; out; ret" },
  { id: "ev-06-loop-sum", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 5; set 0; push 0; set 1; get 1; get 0; add; set 1; get 0; push 1; sub; set 0; get 0; brif 4; get 1; out; ret" },
  { id: "ev-07-neg", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push -15; push 20; add; out; ret" },
  { id: "ev-08-multi-out", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 1; out; push 2; out; push 3; out; ret" },
  { id: "ev-09-trap-arith", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 67108864; push 1; add; out; ret", dumpOnTrap: true },
  { id: "ev-10-trap-addr", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 64; load; out; ret", dumpOnTrap: true },
  { id: "ev-11-trap-fuel", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "push 1; brif 0; ret", fuelMax: 12, dumpOnTrap: true },
  { id: "ev-12-trap-underflow", kind: "exec_vm", bindKind: "none", targetCore: 0, program: "add; ret", dumpOnTrap: true },

  // --- 13..22: bind_bytes (unpacked <= 60 bytes on exec-vm-v1) ---
  { id: "bb-01-len", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "48656c6c6f", off: 0, len: 5, program: "push 0; load; out; ret" },
  { id: "bb-02-first", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "48656c6c6f", off: 0, len: 5, program: "push 1; load; out; ret" },
  { id: "bb-03-sum", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "0102030405", off: 0, len: 5, program: "push 1; load; push 2; load; add; push 3; load; add; push 4; load; add; push 5; load; add; out; ret" },
  { id: "bb-04-slice-off", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "deadbeefcafe", off: 2, len: 2, program: "push 1; load; push 2; load; add; out; ret" },
  { id: "bb-05-empty", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "abcdef", off: 3, len: 0, program: "push 0; load; out; ret" },
  { id: "bb-06-u16-le", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "3412", off: 0, len: 2, program: "push 2; load; push 256; mul; push 1; load; add; out; ret" },
  { id: "bb-07-sqlite-hdr", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "53514c69746520666f726d61742033001000", off: 16, len: 2, program: "push 1; load; push 256; mul; push 2; load; add; out; ret" },
  { id: "bb-08-60bytes", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "01".repeat(60), off: 0, len: 60, program: "push 0; load; push 60; load; add; out; ret" },
  { id: "bb-09-crc-xor-sub", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "0f1e2d3c", off: 0, len: 4, program: "push 4; load; push 1; load; sub; out; ret" },
  { id: "bb-10-mid-slice", kind: "exec_vm", bindKind: "bind_bytes", targetCore: 0, bytesHex: "0011223344556677", off: 3, len: 3, program: "push 1; load; push 2; load; add; push 3; load; add; out; ret" },

  // --- 23..28: bind_bytes_packed3 (<= 180 bytes in 60 cells under 2^26) ---
  { id: "bp-01-3b", kind: "exec_vm", bindKind: "bind_bytes_packed3", targetCore: 0, bytesHex: "010203", off: 0, len: 3, program: "push 0; load; out; push 1; load; out; ret" },
  { id: "bp-02-4b", kind: "exec_vm", bindKind: "bind_bytes_packed3", targetCore: 0, bytesHex: "0a0b0c0d", off: 0, len: 4, program: "push 1; load; out; push 2; load; out; ret" },
  { id: "bp-03-6b", kind: "exec_vm", bindKind: "bind_bytes_packed3", targetCore: 0, bytesHex: "010000020000", off: 0, len: 6, program: "push 1; load; push 2; load; add; out; ret" },
  { id: "bp-04-90b", kind: "exec_vm", bindKind: "bind_bytes_packed3", targetCore: 0, bytesHex: "050000".repeat(30), off: 0, len: 90, program: "push 0; load; out; push 30; load; out; ret" },
  { id: "bp-05-180b", kind: "exec_vm", bindKind: "bind_bytes_packed3", targetCore: 0, bytesHex: "010203".repeat(60), off: 0, len: 180, program: "push 0; load; out; push 60; load; out; ret" },
  { id: "bp-06-off", kind: "exec_vm", bindKind: "bind_bytes_packed3", targetCore: 0, bytesHex: "ffff11223344", off: 2, len: 3, program: "push 1; load; out; ret" },

  // --- 29..34: bind_diff_hunks ---
  { id: "dh-01-clean", kind: "exec_vm", bindKind: "bind_diff_hunks", targetCore: 0, beforeText: "a\nb\nc", afterText: "a\nb\nc", program: "push 0; load; out; ret" },
  { id: "dh-02-one-mod", kind: "exec_vm", bindKind: "bind_diff_hunks", targetCore: 0, beforeText: "a\nb\nc", afterText: "a\nB\nc", program: "push 0; load; out; push 1; load; out; push 2; load; out; push 4; load; out; ret" },
  { id: "dh-03-insert2", kind: "exec_vm", bindKind: "bind_diff_hunks", targetCore: 0, beforeText: "a\nc", afterText: "a\nb1\nb2\nc", program: "push 0; load; out; push 4; load; push 2; load; sub; out; ret" },
  { id: "dh-04-delete1", kind: "exec_vm", bindKind: "bind_diff_hunks", targetCore: 0, beforeText: "a\nb\nc", afterText: "a\nc", program: "push 0; load; out; push 4; load; push 2; load; sub; out; ret" },
  { id: "dh-05-two-hunks", kind: "exec_vm", bindKind: "bind_diff_hunks", targetCore: 0, beforeText: "1\n2\n3\n4\n5", afterText: "1\nX\n3\nY\n5", program: "push 0; load; out; push 5; load; out; ret" },
  { id: "dh-06-append", kind: "exec_vm", bindKind: "bind_diff_hunks", targetCore: 0, beforeText: "line1", afterText: "line1\nline2\nline3", program: "push 0; load; out; push 4; load; out; ret" },

  // --- 35..40: bind_ints ---
  { id: "bi-01-sum", kind: "exec_vm", bindKind: "bind_ints", targetCore: 0, ints: [10, 20, 30, 40], program: "push 1; load; push 2; load; add; push 3; load; add; push 4; load; add; out; ret" },
  { id: "bi-02-ledger", kind: "exec_vm", bindKind: "bind_ints", targetCore: 0, ints: [1000, -250, -300, -450], program: "push 1; load; push 2; load; add; push 3; load; add; push 4; load; add; out; ret" },
  { id: "bi-03-milp-slack", kind: "exec_vm", bindKind: "bind_ints", targetCore: 0, ints: [500, 120, 210, 170], program: "push 1; load; push 2; load; sub; push 3; load; sub; push 4; load; sub; out; ret" },
  { id: "bi-04-count", kind: "exec_vm", bindKind: "bind_ints", targetCore: 0, ints: [-5, 0, 5, 10, 15], program: "push 0; load; out; push 5; load; out; ret" },
  { id: "bi-05-max-bound", kind: "exec_vm", bindKind: "bind_ints", targetCore: 0, ints: [67108864, -67108864], program: "push 1; load; push 2; load; add; out; ret" },
  { id: "bi-06-empty", kind: "exec_vm", bindKind: "bind_ints", targetCore: 0, ints: [], program: "push 0; load; out; ret" },

  // --- 41..44: bind_ast_tokens on exec-vm-v1 ---
  { id: "ba-01-count", kind: "exec_vm", bindKind: "bind_ast_tokens", targetCore: 0, sourceText: "fn(a[0]) { return 1; }", program: "push 0; load; out; ret" },
  { id: "ba-02-pair-sum", kind: "exec_vm", bindKind: "bind_ast_tokens", targetCore: 0, sourceText: "({})", program: "push 1; load; push 2; load; add; push 3; load; add; push 4; load; add; out; ret" },
  { id: "ba-03-unbal-sum", kind: "exec_vm", bindKind: "bind_ast_tokens", targetCore: 0, sourceText: "((", program: "push 1; load; push 2; load; add; out; ret" },
  { id: "ba-04-quotes", kind: "exec_vm", bindKind: "bind_ast_tokens", targetCore: 0, sourceText: "\"hi\" 'x'", program: "push 0; load; out; push 1; load; out; push 3; load; out; ret" },

  // --- 45..48: bind_struct_layout on exec-vm-v1 ---
  { id: "bs-01-fields", kind: "exec_vm", bindKind: "bind_struct_layout", targetCore: 0, structFields: [{ size: 1, align: 1 }, { size: 4, align: 4 }, { size: 8, align: 8 }], program: "push 0; load; out; push 1; load; push 3; load; add; push 5; load; add; out; ret" },
  { id: "bs-02-single", kind: "exec_vm", bindKind: "bind_struct_layout", targetCore: 0, structFields: [{ size: 16, align: 8 }], program: "push 1; load; out; push 2; load; out; ret" },
  { id: "bs-03-aligned-pair", kind: "exec_vm", bindKind: "bind_struct_layout", targetCore: 0, structFields: [{ size: 4, align: 4 }, { size: 4, align: 4 }], program: "push 1; load; push 3; load; add; out; ret" },
  { id: "bs-04-packed-check", kind: "exec_vm", bindKind: "bind_struct_layout", targetCore: 0, structFields: [{ size: 2, align: 2 }, { size: 2, align: 2 }, { size: 4, align: 4 }], program: "push 1; load; push 3; load; add; push 5; load; add; out; ret" },

  // --- 49..52: Class-E Wasm Core 0 (`oa.wasm.ast-delim-balance.v1`) ---
  { id: "wc0-01-balanced", kind: "wasm_core", coreId: "oa.wasm.ast-delim-balance.v1", bindKind: "bind_ast_tokens", targetCore: 1, sourceText: "fn foo(x: [int]) { return \"(]\"; }", params: [0] },
  { id: "wc0-02-unbalanced", kind: "wasm_core", coreId: "oa.wasm.ast-delim-balance.v1", bindKind: "bind_ast_tokens", targetCore: 1, sourceText: "fn bad(x: [int) {}", params: [0] },
  { id: "wc0-03-unclosed-quote", kind: "wasm_core", coreId: "oa.wasm.ast-delim-balance.v1", bindKind: "bind_ast_tokens", targetCore: 1, sourceText: "let s = \"unterminated;", params: [0] },
  { id: "wc0-04-nested-ok", kind: "wasm_core", coreId: "oa.wasm.ast-delim-balance.v1", bindKind: "bind_ast_tokens", targetCore: 1, sourceText: "{[(()[])]}", params: [0] },

  // --- 53..56: Class-E Wasm Core 1 (`oa.wasm.secret-entropy-luhn.v1`) ---
  { id: "wc1-01-valid-luhn", kind: "wasm_core", coreId: "oa.wasm.secret-entropy-luhn.v1", bindKind: "bind_ints", targetCore: 1, ints: [4, 5, 3, 2, 0, 1, 5, 1, 1, 2, 8, 3, 0, 3, 6, 6], params: [4] },
  { id: "wc1-02-bad-check", kind: "wasm_core", coreId: "oa.wasm.secret-entropy-luhn.v1", bindKind: "bind_ints", targetCore: 1, ints: [4, 5, 3, 2, 0, 1, 5, 1, 1, 2, 8, 3, 0, 3, 6, 7], params: [4] },
  { id: "wc1-03-low-entropy", kind: "wasm_core", coreId: "oa.wasm.secret-entropy-luhn.v1", bindKind: "bind_ints", targetCore: 1, ints: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], params: [2] },
  { id: "wc1-04-short-reject", kind: "wasm_core", coreId: "oa.wasm.secret-entropy-luhn.v1", bindKind: "bind_ints", targetCore: 1, ints: [4, 5, 3, 2, 1], params: [1] },

  // --- 57..60: Class-E Wasm Core 2 (`oa.wasm.conservation-check.v1`) ---
  { id: "wc2-01-conserved", kind: "wasm_core", coreId: "oa.wasm.conservation-check.v1", bindKind: "bind_ints", targetCore: 1, ints: [100000, 75000, 24000, 1000, 150] },
  { id: "wc2-02-fee-too-high", kind: "wasm_core", coreId: "oa.wasm.conservation-check.v1", bindKind: "bind_ints", targetCore: 1, ints: [100000, 75000, 20000, 5000, 150] },
  { id: "wc2-03-imbalanced", kind: "wasm_core", coreId: "oa.wasm.conservation-check.v1", bindKind: "bind_ints", targetCore: 1, ints: [100000, 75000, 24001, 1000, 200] },
  { id: "wc2-04-exact-bps", kind: "wasm_core", coreId: "oa.wasm.conservation-check.v1", bindKind: "bind_ints", targetCore: 1, ints: [50000, 49500, 0, 500, 100] },

  // --- 61..66: Class-E Wasm Core 3 (`oa.wasm.diff-hunk-offsets.v1`) ---
  { id: "wc3-01-clean", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, beforeText: "a\nb\nc", afterText: "a\nb\nc", params: [0] },
  { id: "wc3-02-insert-shift", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, beforeText: "a\nc", afterText: "a\nb1\nb2\nc", params: [2] },
  { id: "wc3-03-two-hunks-mid", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, beforeText: "1\n2\n3\n4\n5", afterText: "1\nX1\nX2\n3\n5", params: [3] },
  { id: "wc3-04-two-hunks-tail", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, beforeText: "1\n2\n3\n4\n5", afterText: "1\nX1\nX2\n3\n5", params: [5] },
  { id: "wc3-05-deleted-line", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, beforeText: "1\n2\n3", afterText: "1\n3", params: [2] },
  { id: "wc3-06-overlap-reject", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, hunkQuads: [2, 4, 2, 4, 5, 1, 5, 1], params: [0] },
  { id: "wc3-07-i32-wrap-int32-max", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, hunkQuads: [1, 1, 1, 11], params: [2147483647] },
  { id: "wc3-08-i32-wrap-uint32-max", kind: "wasm_core", coreId: "oa.wasm.diff-hunk-offsets.v1", bindKind: "bind_diff_hunks", targetCore: 1, hunkQuads: [1, 1, 1, 11], params: [4294967295] },
  { id: "wc0-05-callbuf-60-params", kind: "wasm_core", coreId: "oa.wasm.ast-delim-balance.v1", bindKind: "bind_ast_tokens", targetCore: 1, sourceText: "({[]})", params: Array.from({ length: 60 }, (_, idx) => (idx === 0 ? 0 : idx * 7)) }
]

export function buildProjectionForVector(v: TassadarParityVector): FenixBindProjection | undefined {
  const core = v.targetCore === 1 ? FENIX_CORE_WASM_EXEC_V1 : FENIX_CORE_EXEC_VM_V1
  switch (v.bindKind) {
    case "none":
      return undefined
    case "bind_bytes":
      return bindBytes(Buffer.from(v.bytesHex ?? "", "hex"), v.off ?? 0, v.len ?? 0, "unpacked", core)
    case "bind_bytes_packed3":
      return bindBytes(Buffer.from(v.bytesHex ?? "", "hex"), v.off ?? 0, v.len ?? 0, "packed3", core)
    case "bind_diff_hunks":
      if (v.hunkQuads && v.hunkQuads.length % 4 === 0) {
        const nHunks = v.hunkQuads.length / 4
        return encodeBindProjection(core, FENIX_BIND_DIFF_HUNKS, [nHunks, ...v.hunkQuads])
      }
      return bindDiffHunks(v.beforeText ?? "", v.afterText ?? "", core)
    case "bind_ints":
      return bindInts(v.ints ?? [], core)
    case "bind_ast_tokens":
      return bindAstTokens(v.sourceText ?? "", core)
    case "bind_struct_layout":
      return bindStructLayout(v.structFields ?? [], core)
  }
}

export function evaluateParityVector(v: TassadarParityVector): TassadarParityExpected {
  const proj = buildProjectionForVector(v)
  const outcome =
    v.kind === "exec_vm"
      ? evalExecVmWithBind(v.program ?? "", proj, {
          fuelMax: v.fuelMax ?? 4096,
          dumpOnTrap: v.dumpOnTrap ?? false
        })
      : evalClassEWasmCore(v.coreId!, proj!, v.params ?? [])

  return {
    id: v.id,
    ok: outcome.ok,
    exitCode: outcome.receipt.exit_code,
    trapKind: outcome.receipt.trap_kind,
    fuelUsed: outcome.receipt.fuel_used,
    stdout: outcome.stdout,
    bindSpecSha256: outcome.receipt.bind_spec_sha256,
    vmCommitSha256: outcome.receipt.vm_commit_sha256,
    lossMask: outcome.receipt.loss_mask,
    ...(outcome.receipt.trap_snapshot?.enabled
      ? {
          trapPc: outcome.receipt.trap_snapshot.pc,
          trapLastOp: outcome.receipt.trap_snapshot.last_op
        }
      : {})
  }
}
