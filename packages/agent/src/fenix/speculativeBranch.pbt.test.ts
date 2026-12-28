import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  DRAGOON_TASSADAR_SIDECAR_MAGIC,
  FENIX_CORE_EXEC_VM_V1,
  FENIX_CORE_WASM_EXEC_V1,
  FenixCowfsWorkspace,
  bindAstTokens,
  bindBytes,
  createZealotPrmBranchScorer,
  delegateFenixTassadar,
  evalClassEWasmCore,
  runSpeculativeFenixBranches
} from "./index.ts"

describe("Speculative K=4..8 Fenix cowfs branching + Zealot-PRM + Dragoon-Tassadar delegation", () => {
  propTest(
    "selects highest PRM passing branch, exhibits 0 cross-branch bleed, and rolls back cleanly on all-fail",
    property(
      gen.array(
        gen.record({
          valid: gen.bool(),
          score: gen.int({ min: -100, max: 100 }),
          body: gen.string({ maxLength: 24 })
        }),
        { minLength: 4, maxLength: 8 }
      ),
      async (specs) => {
        const ws = new FenixCowfsWorkspace({
          "src/main.ts": "export const v = 0;\n",
          "src/keep.ts": "immutable\n"
        })
        const beforeSha = ws.overlaySha256("main")

        const candidates = specs.map((s, idx) => ({
          id: `cand-${idx}`,
          mutations: [
            {
              kind: "write" as const,
              path: "src/main.ts",
              content: s.valid
                ? `export function f${idx}() { return ${idx}; } // ${s.body.replace(/[()[\]{}"']/g, "")}\n`
                : `export function broken${idx}( { return ${idx};\n`
            }
          ]
        }))

        const result = await runSpeculativeFenixBranches({
          workspace: ws,
          candidates,
          verifier: (workspace, branchId) => {
            const src = workspace.readFile("src/main.ts", branchId) ?? ""
            const proj = bindAstTokens(src, FENIX_CORE_WASM_EXEC_V1)
            const ev = evalClassEWasmCore("oa.wasm.ast-delim-balance.v1", proj, [0], {
              workspace,
              branchId
            })
            return {
              passed: ev.ok && ev.stdout === "1",
              receipt: ev.receipt
            }
          },
          prmScoreFn: ({ candidate }) => {
            const idx = Number.parseInt(candidate.id.replace("cand-", ""), 10)
            return specs[idx]!.score / 100
          }
        })

        // All speculative branches MUST be cleaned up and perform 0 disk writes
        expect(ws.listBranches()).toEqual(["main"])
        expect(result.diskWritesDuringTrials).toBe(0)
        expect(result.forkLatencyMs).toBeLessThan(1.0)
        // Untouched file MUST never bleed
        expect(ws.readFile("src/keep.ts", "main")).toBe("immutable\n")

        const passingSpecs = specs
          .map((s, idx) => ({ ...s, id: `cand-${idx}` }))
          .filter((s) => s.valid)
          .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id < b.id ? -1 : 1))

        if (passingSpecs.length === 0) {
          expect(result.winner).toBeUndefined()
          expect(result.committed).toBe(false)
          expect(result.mainOverlayShaAfter).toBe(beforeSha)
          expect(ws.readFile("src/main.ts", "main")).toBe("export const v = 0;\n")
        } else {
          const expectedWinner = passingSpecs[0]!
          expect(result.committed).toBe(true)
          expect(result.winner?.candidateId).toBe(expectedWinner.id)
          expect(result.mainOverlayShaAfter).toBe(result.winner?.overlaySha256)
          expect(result.winner?.verification.receipt?.loss_mask).toBe(0)
        }
      }
    )
  )

  it("delegates Fenix /bind -> Dragoon-Tassadar-300M v4 -> <exec_call> -> /dev/tassadar with Ch. 234 receipt & --dump-on-trap", async () => {
    const ws = new FenixCowfsWorkspace({ "data/header.bin": "\x10\x00" })
    const bytes = ws.readBytes("data/header.bin")!
    const proj = bindBytes(bytes, 0, 2, "unpacked", FENIX_CORE_EXEC_VM_V1)

    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          execCallXml: "<exec_call>push 1; load; push 256; mul; push 2; load; add; out; ret</exec_call>",
          tokPerSec: 247.5
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )

    const res = await delegateFenixTassadar({
      task: "Decode 2-byte big-endian SQLite page size from /bind mem[1..2]",
      workspace: ws,
      bindProjection: proj,
      dragoonBaseUrl: "http://127.0.0.1:8095",
      fetchImpl: fakeFetch
    })

    expect(res.ok).toBe(true)
    expect(res.source).toBe("dragoon_tassadar_v4")
    expect(res.evalOutcome?.stdout).toBe("4096")
    expect(res.receipt?.loss_mask).toBe(0)
    expect(res.receipt?.vm_commit_sha256).toMatch(/^[0-9a-f]{64}$/)

    // Trap diagnostic capture with --dump-on-trap
    const trapRes = await delegateFenixTassadar({
      task: "Trigger overflow trap",
      directAsm: "push 67108864; push 1; add; out; ret",
      dumpOnTrap: true
    })
    expect(trapRes.ok).toBe(false)
    expect(trapRes.receipt?.trap_kind).toBe("arithmetic")
    expect(trapRes.receipt?.trap_snapshot?.enabled).toBe(true)
    expect(trapRes.receipt?.trap_snapshot?.pc).toBe(2)
    expect(DRAGOON_TASSADAR_SIDECAR_MAGIC).toBe("DQ8V0001")

    // Zealot-PRM scorer + #commit artifact materialization
    const prmScorer = createZealotPrmBranchScorer({
      fetchImpl: async () =>
        new Response(JSON.stringify({ score: 0.92 }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
    })
    const commitWs = new FenixCowfsWorkspace({ "src/val.ts": "export const x = 1;\n" })
    const specWithPrm = await runSpeculativeFenixBranches({
      workspace: commitWs,
      candidates: [
        { id: "c1", mutations: [{ kind: "write", path: "src/val.ts", content: "export const x = 42;\n" }] }
      ],
      verifier: () => ({ passed: true }),
      prmScoreFn: prmScorer
    })
    expect(specWithPrm.committed).toBe(true)
    expect(specWithPrm.winner?.prmScore).toBeCloseTo(0.92, 4)

    const committedDel = await delegateFenixTassadar({
      task: "Emit deterministic result and persist #commit artifact",
      directAsm: "push 7; push 6; mul; out; ret",
      workspace: commitWs,
      commitArtifactCallId: "call-42"
    })
    expect(committedDel.ok).toBe(true)
    expect(commitWs.readFile(".fenix/artifacts/call-42.json")).toContain("\"fenix_exec_artifact.v1\"")
  })
})
