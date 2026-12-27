import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import { FenixCowfsWorkspace } from "../../../fenix/fenixCowfs.ts"
import { evalExecVmWithBind } from "../../../fenix/tassadarBind.ts"
import { execVmTool } from "../../../tools/workspace/execVmTool.ts"
import { ZeratulTurnController } from "../controller.ts"
import { ZeratulWorkingMemory } from "../workingMemory.ts"

describe("Zeratul live Tassadar exec_vm & speculative cowfs controller wiring", () => {
  it("execVmTool runs direct asm + Fenix /bind and attaches fenix_exec_receipt.v1 (loss_mask=0) to Zeratul telemetry", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeratul-tassadar-"))
    try {
      fs.writeFileSync(path.join(tmpDir, "hdr.bin"), Buffer.from([10, 20, 30, 40]))
      // bindBytes places length at mem[0]=4 and bytes at mem[1..4] = [10,20,30,40]
      const toolOut = await Effect.runPromise(
        execVmTool.executeRaw(
          JSON.stringify({
            asm: "push 1; load; push 2; load; add; push 3; load; add; push 4; load; add; out; ret",
            bind_path: "hdr.bin",
            bind_kind: "bytes",
            bind_offset: 0,
            bind_len: 4
          }),
          { cwd: tmpDir, sessionId: "ses_tassadar_test", agentId: "zeratul", confineWorkspace: true }
        )
      )
      expect(toolOut.ok).toBe(true)
      expect(toolOut.content).toContain(">100</exec_result>")
      expect(toolOut.content).toContain("[fenix_exec_receipt.v1]")

      const mem = new ZeratulWorkingMemory()
      const ctrl = new ZeratulTurnController({
        sessionId: "ses_tassadar_test",
        turnId: "turn_1",
        turnNumber: 1,
        prompt: "Verify header byte sum via exec_vm",
        memory: mem,
        cwd: tmpDir,
        autoBootZealot: false
      })
      await Effect.runPromise(
        ctrl.ingestToolRoundEffect([
          {
            toolName: "exec_vm",
            rawArgs: JSON.stringify({ bind_path: "hdr.bin" }),
            ok: toolOut.ok,
            output: toolOut.content,
            preview: toolOut.preview
          }
        ])
      )
      expect(ctrl.getFenixExecReceipts()).toHaveLength(1)
      expect(ctrl.getFenixExecReceipts()[0]!.loss_mask).toBe(0)
      const frame = ctrl.finalizeTurn({ roundsExecuted: 1 })
      expect(frame.fenixExecReceipts).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("rehearseSpeculativeEditsEffect selects verified PRM winner across K=4 in-memory cowfs branches and discards losers", async () => {
    const ws = new FenixCowfsWorkspace({ "src/calc.ts": "export const val = 0\n" })
    const mem = new ZeratulWorkingMemory()
    const ctrl = new ZeratulTurnController({
      sessionId: "ses_spec_test",
      turnId: "turn_2",
      turnNumber: 1,
      prompt: "Fix calc constant",
      memory: mem,
      autoBootZealot: false
    })

    const selection = await Effect.runPromise(
      ctrl.rehearseSpeculativeEditsEffect({
        workspace: ws,
        candidates: [
          { id: "c0", mutations: [{ kind: "write", path: "src/calc.ts", content: "export const val = 1\n" }] },
          { id: "c1", mutations: [{ kind: "write", path: "src/calc.ts", content: "export const val = 42\n" }] },
          { id: "c2", mutations: [{ kind: "write", path: "src/calc.ts", content: "export const val = 42\n// clean\n" }] },
          { id: "c3", mutations: [{ kind: "write", path: "src/calc.ts", content: "export const val = -1\n" }] }
        ],
        verifier: async (w, b) => {
          const text = Buffer.from(w.readFile("src/calc.ts", b) ?? []).toString("utf8")
          const passed = text.includes("= 42")
          const ev = evalExecVmWithBind(passed ? "push 42; out; ret" : "push 0; out; ret")
          return { passed: passed && ev.ok, receipt: ev.receipt }
        },
        prmScoreFn: async ({ candidate }) => (candidate.id === "c2" ? 0.94 : 0.72)
      })
    )

    expect(selection.winner?.candidateId).toBe("c2")
    expect(selection.committed).toBe(true)
    expect(Buffer.from(ws.readFile("src/calc.ts") ?? []).toString("utf8")).toContain("// clean")
    expect(ws.listBranches()).toEqual(["main"])
    expect(ctrl.getFenixExecReceipts().length).toBeGreaterThanOrEqual(4)
  })
})
