import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  TASSADAR_PARITY_VECTORS,
  evaluateParityVector
} from "./tassadarParityVectors.ts"
import { FenixCowfsWorkspace } from "./fenixCowfs.ts"
import { FENIX_CORE_WASM_EXEC_V1, fenixNsPathSafe } from "./fenixPolicy.ts"
import { bindAstTokens, bindInts, evalClassEWasmCore } from "./tassadarBind.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../../..")

describe("Fenix Tier-0A /dev/tassadar + /bind 66-vector cross-platform deterministic parity suite", () => {
  it("contains >= 60 canonical vectors and matches committed cross-platform fixture JSON", () => {
    expect(TASSADAR_PARITY_VECTORS.length).toBeGreaterThanOrEqual(66)
    const fixturePath = path.join(__dirname, "tassadar-parity-vectors-v1.json")
    const parsed = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      count: number
      vectors: Array<{ expected: unknown }>
    }
    expect(parsed.count).toBe(TASSADAR_PARITY_VECTORS.length)
    expect(parsed.vectors.map((v) => v.expected)).toEqual(
      TASSADAR_PARITY_VECTORS.map((v) => evaluateParityVector(v))
    )
  })

  it("evaluates all 66 vectors deterministically with loss_mask=0 and < 2ms p95 latency", () => {
    const latencies: number[] = []
    const firstPass = TASSADAR_PARITY_VECTORS.map((v) => {
      const t0 = performance.now()
      const res = evaluateParityVector(v)
      latencies.push(performance.now() - t0)
      expect(res.lossMask).toBe(0)
      expect(res.vmCommitSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(res.bindSpecSha256).toMatch(/^[0-9a-f]{64}$/)
      return res
    })

    // Deterministic replay produces identical receipts
    const secondPass = TASSADAR_PARITY_VECTORS.map((v) => evaluateParityVector(v))
    expect(secondPass).toEqual(firstPass)

    // Spot-check key semantic outputs across every primitive & all 4 Class-E cores
    const byId = new Map(firstPass.map((r) => [r.id, r]))
    expect(byId.get("ev-01-add")?.stdout).toBe("42")
    expect(byId.get("ev-06-loop-sum")?.stdout).toBe("15")
    expect(byId.get("ev-09-trap-arith")?.trapKind).toBe("arithmetic")
    expect(byId.get("ev-09-trap-arith")?.trapPc).toBe(2)
    expect(byId.get("ev-10-trap-addr")?.trapKind).toBe("address")
    expect(byId.get("ev-11-trap-fuel")?.trapKind).toBe("out_of_fuel")
    expect(byId.get("bb-03-sum")?.stdout).toBe("15")
    expect(byId.get("bb-07-sqlite-hdr")?.stdout).toBe("4096")
    expect(byId.get("bp-01-3b")?.stdout).toBe("3,197121")
    expect(byId.get("bp-05-180b")?.stdout).toBe("180,197121")
    expect(byId.get("dh-02-one-mod")?.stdout).toBe("1,2,1,1")
    expect(byId.get("dh-03-insert2")?.stdout).toBe("1,2")
    expect(byId.get("bi-01-sum")?.stdout).toBe("100")
    expect(byId.get("bi-02-ledger")?.stdout).toBe("0")
    expect(byId.get("ba-01-count")?.stdout).toBe("6")
    expect(byId.get("bs-01-fields")?.stdout).toBe("3,13")
    expect(byId.get("wc0-01-balanced")?.stdout).toBe("1")
    expect(byId.get("wc0-02-unbalanced")?.stdout).toBe("0")
    expect(byId.get("wc0-03-unclosed-quote")?.stdout).toBe("0")
    expect(byId.get("wc0-04-nested-ok")?.stdout).toBe("1")
    expect(byId.get("wc1-01-valid-luhn")?.stdout).toBe("1")
    expect(byId.get("wc1-02-bad-check")?.stdout).toBe("0")
    expect(byId.get("wc1-03-low-entropy")?.stdout).toBe("0")
    expect(byId.get("wc1-04-short-reject")?.stdout).toBe("0")
    expect(byId.get("wc2-01-conserved")?.stdout).toBe("1")
    expect(byId.get("wc2-02-fee-too-high")?.stdout).toBe("0")
    expect(byId.get("wc2-03-imbalanced")?.stdout).toBe("0")
    expect(byId.get("wc2-04-exact-bps")?.stdout).toBe("1")
    expect(byId.get("wc3-01-clean")?.stdout).toBe("1")
    expect(byId.get("wc3-02-insert-shift")?.stdout).toBe("4")
    expect(byId.get("wc3-03-two-hunks-mid")?.stdout).toBe("4")
    expect(byId.get("wc3-04-two-hunks-tail")?.stdout).toBe("5")
    expect(byId.get("wc3-05-deleted-line")?.stdout).toBe("0")
    expect(byId.get("wc3-06-overlap-reject")?.stdout).toBe("0")
    expect(byId.get("wc3-07-i32-wrap-int32-max")?.stdout).toBe("-2147483639")
    expect(byId.get("wc3-08-i32-wrap-uint32-max")?.stdout).toBe("0")
    expect(byId.get("wc3-08-i32-wrap-uint32-max")?.fuelUsed).toBe(8)
    expect(byId.get("wc0-05-callbuf-60-params")?.stdout).toBe("1")

    latencies.sort((a, b) => a - b)
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0
    expect(p95).toBeLessThan(2.0)
  })

  it("proves 100% bit-exact vm_commit_sha256 & bind_spec_sha256 parity against compiled C11 fenix-bind-oracle", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fenix-c11-parity-"))
    const oracleBin = path.join(tmpDir, "fenix-bind-oracle")
    const buildScript = path.join(REPO_ROOT, "runtime/local/fenix/build-oracle.sh")
    try {
      execFileSync("bash", [buildScript, oracleBin], {
        cwd: REPO_ROOT,
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"]
      })

      const jsonlIn = TASSADAR_PARITY_VECTORS.map((v) => JSON.stringify(v)).join("\n") + "\n"
      const rawOut = execFileSync(oracleBin, [], {
        input: jsonlIn,
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: 8 * 1024 * 1024
      })

      const c11Rows = rawOut
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as {
          id: string
          ok: boolean
          exitCode: number
          out: string
          trapKind: string
          fuelUsed: number
          bindSpecSha256: string
          vmCommitSha256: string
          lossMask: number
          trapDump?: { pc: number; lastOp: number; stackTop: number[] }
        })

      expect(c11Rows).toHaveLength(TASSADAR_PARITY_VECTORS.length)

      for (let i = 0; i < TASSADAR_PARITY_VECTORS.length; i++) {
        const vec = TASSADAR_PARITY_VECTORS[i]!
        const tsExp = evaluateParityVector(vec)
        const cRow = c11Rows[i]!
        expect(cRow.id).toBe(tsExp.id)
        expect(cRow.ok).toBe(tsExp.ok)
        expect(cRow.exitCode).toBe(tsExp.exitCode)
        expect(cRow.trapKind).toBe(tsExp.trapKind)
        expect(cRow.fuelUsed).toBe(tsExp.fuelUsed)
        expect(cRow.out).toBe(tsExp.stdout)
        expect(cRow.bindSpecSha256).toBe(tsExp.bindSpecSha256)
        expect(cRow.vmCommitSha256).toBe(tsExp.vmCommitSha256)
        expect(cRow.lossMask).toBe(0)
        if (tsExp.trapPc !== undefined) {
          expect(cRow.trapDump?.pc).toBe(tsExp.trapPc)
          expect(cRow.trapDump?.lastOp).toBe(tsExp.trapLastOp)
        }
      }

      // Verify C11 oracle rejects UINT32_MAX (4294967295) in bind_ints identically to TS (no int32 truncation)
      expect(() => bindInts([4294967295], FENIX_CORE_WASM_EXEC_V1)).toThrow(/value_range/)
      const u32RejectOut = execFileSync(oracleBin, [], {
        input:
          JSON.stringify({
            id: "u32_max_wasm",
            kind: "wasm_core",
            coreId: "oa.wasm.ast-delim-balance.v1",
            targetCore: 1,
            bindKind: "bind_ints",
            ints: [4294967295]
          }) + "\n",
        encoding: "utf8",
        timeout: 10_000
      })
      const u32Row = JSON.parse(u32RejectOut.trim()) as {
        id: string
        ok: boolean
        status: string
        policyStatus: number
      }
      expect(u32Row.id).toBe("u32_max_wasm")
      expect(u32Row.ok).toBe(false)
      expect(u32Row.status).toBe("bind_rejected")
      expect(u32Row.policyStatus).toBe(7)

      // Verify >256 param streaming hash parity (param_count = 260) across TS and C11
      const params260 = Array.from({ length: 260 }, (_, idx) => (idx === 0 ? 0 : idx + 1))
      const ts260 = evalClassEWasmCore(
        "oa.wasm.ast-delim-balance.v1",
        bindAstTokens("()", FENIX_CORE_WASM_EXEC_V1),
        params260
      )
      const c260Out = execFileSync(oracleBin, [], {
        input:
          JSON.stringify({
            id: "callbuf_260_params",
            kind: "wasm_core",
            coreId: "oa.wasm.ast-delim-balance.v1",
            targetCore: 1,
            bindKind: "bind_ast_tokens",
            sourceText: "()",
            params: params260
          }) + "\n",
        encoding: "utf8",
        timeout: 10_000
      })
      const c260Row = JSON.parse(c260Out.trim()) as { vmCommitSha256: string; out: string }
      expect(c260Row.out).toBe(ts260.stdout)
      expect(c260Row.vmCommitSha256).toBe(ts260.receipt.vm_commit_sha256)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)

  it("commits fenix_exec_artifact.v1 on evalClassEWasmCore and rejects CRLF/control bytes in fenixNsPathSafe", () => {
    expect(fenixNsPathSafe("workspace/a\r\nX-Fenix-Path: readonly/pinned.txt")).toBe("bad_path")
    expect(fenixNsPathSafe("workspace/a\nb.txt")).toBe("bad_path")
    expect(fenixNsPathSafe("workspace/a\x7fb.txt")).toBe("bad_path")
    expect(fenixNsPathSafe("workspace/ok file.txt")).toBe("ok")

    const ws = new FenixCowfsWorkspace({ "src/a.ts": "function f() { return (1 + 2); }\n" })
    const inSha = ws.overlaySha256("main")
    const out = evalClassEWasmCore(
      "oa.wasm.ast-delim-balance.v1",
      bindAstTokens(ws.readFile("src/a.ts")!, FENIX_CORE_WASM_EXEC_V1),
      [0],
      { workspace: ws, branchId: "main", commitArtifactCallId: "wasm-call-1" }
    )
    expect(out.ok).toBe(true)
    expect(out.receipt.overlay_in_sha256).toBe(inSha)
    expect(out.receipt.overlay_out_sha256).not.toBe(inSha)
    expect(out.receipt.overlay_out_sha256).toBe(ws.overlaySha256("main"))
    const artifact = JSON.parse(ws.readFile(".fenix/artifacts/wasm-call-1.json")!) as {
      schema: string
      tier: string
      outputs: number[]
      stdout: string
      vm_commit_sha256: string
    }
    expect(artifact).toEqual({
      schema: "fenix_exec_artifact.v1",
      tier: "tier0a_wasm_exec_v1",
      outputs: [1],
      stdout: "1",
      vm_commit_sha256: out.receipt.vm_commit_sha256
    })
  })
})
