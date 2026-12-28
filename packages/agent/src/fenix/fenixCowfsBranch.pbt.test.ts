import { describe, expect, it } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  FENIX_BIND_BYTES,
  FENIX_BIND_BYTES_PACK3,
  FENIX_CORE_EXEC_VM_V1,
  FENIX_CORE_WASM_EXEC_V1,
  FENIX_MOUNT_DENY,
  FENIX_MOUNT_RO,
  FENIX_MOUNT_RW,
  FenixCowfsWorkspace,
  FenixNamespace,
  fenixNsParseMountMode,
  fenixNsPathSafe,
  fenixNsValidateBindSlice,
  fenixNsValidateBudgets
} from "./index.ts"

const SAFE_NAMES = ["a.txt", "b.ts", "dir/c.md", "dir/sub/d.json", "e.coax", "f.swift"] as const

describe("Fenix cowfs multi-branch & FenixNS policy PBT", () => {
  propTest(
    "K=8 concurrent cowfs branches exhibit zero cross-branch bleed and deterministic overlaySha256",
    property(
      gen.array(
        gen.record({
          branchIdx: gen.int({ min: 0, max: 7 }),
          op: gen.constantFrom("write" as const, "delete" as const, "rename" as const),
          fileIdx: gen.int({ min: 0, max: SAFE_NAMES.length - 1 }),
          dstIdx: gen.int({ min: 0, max: SAFE_NAMES.length - 1 }),
          payload: gen.string({ maxLength: 24 })
        }),
        { minLength: 1, maxLength: 32 }
      ),
      (ops, cx) => {
        cx.collect(ops.length > 16 ? "long" : "short")
        const base: Record<string, string> = {
          "a.txt": "base-a",
          "b.ts": "base-b",
          "dir/c.md": "base-c",
          "dir/sub/d.json": "{\"v\":1}"
        }
        const ws = new FenixCowfsWorkspace(base)
        const mainShaBefore = ws.overlaySha256("main")
        const mainSnapBefore = ws.listPaths("main").map((p) => [p, ws.readFile(p, "main")])

        // Fork K=8 concurrent isolated branches
        for (let k = 0; k < 8; k++) {
          ws.forkBranch(`br-${k}`)
          expect(ws.overlaySha256(`br-${k}`)).toBe(mainShaBefore)
        }

        // Apply operations to branches 0..6, leaving branch 7 untouched as an isolation sentinel
        const expectedTouched = new Set<number>()
        for (const step of ops) {
          if (step.branchIdx === 7) continue
          const br = `br-${step.branchIdx}`
          const src = SAFE_NAMES[step.fileIdx]!
          const dst = SAFE_NAMES[step.dstIdx]!
          if (step.op === "write") {
            ws.writeFile(src, step.payload, br)
            expect(ws.readFile(src, br)).toBe(step.payload)
            expectedTouched.add(step.branchIdx)
          } else if (step.op === "delete") {
            ws.deleteFile(src, br)
            expect(ws.readFile(src, br)).toBeUndefined()
            expectedTouched.add(step.branchIdx)
          } else if (step.op === "rename" && src !== dst && ws.readBytes(src, br) !== undefined) {
            const beforeVal = ws.readFile(src, br)
            ws.renameFile(src, dst, br)
            expect(ws.readFile(dst, br)).toBe(beforeVal)
            expect(ws.readFile(src, br)).toBeUndefined()
            expectedTouched.add(step.branchIdx)
          }
        }

        // Main and untouched branch 7 MUST have zero bleed
        expect(ws.overlaySha256("main")).toBe(mainShaBefore)
        expect(ws.overlaySha256("br-7")).toBe(mainShaBefore)
        expect(ws.listPaths("main").map((p) => [p, ws.readFile(p, "main")])).toEqual(mainSnapBefore)
        expect(ws.listPaths("br-7").map((p) => [p, ws.readFile(p, "br-7")])).toEqual(mainSnapBefore)

        // Commit br-0 -> main takes br-0's exact overlaySha256; discard remaining branches
        const br0Sha = ws.overlaySha256("br-0")
        const br0Files = ws.listPaths("br-0").map((p) => [p, ws.readFile(p, "br-0")])
        ws.commitBranch("br-0")
        expect(ws.overlaySha256("main")).toBe(br0Sha)
        expect(ws.listPaths("main").map((p) => [p, ws.readFile(p, "main")])).toEqual(br0Files)
        expect(ws.hasBranch("br-0")).toBe(false)

        for (let k = 1; k < 8; k++) {
          expect(ws.discardBranch(`br-${k}`)).toBe(true)
        }
        expect(ws.listBranches()).toEqual(["main"])
      }
    )
  )

  propTest(
    "overlaySha256 is invariant to write insertion order",
    property(
      gen.record({
        a: gen.string({ maxLength: 32 }),
        b: gen.string({ maxLength: 32 }),
        c: gen.string({ maxLength: 32 })
      }),
      ({ a, b, c }) => {
        const ws1 = new FenixCowfsWorkspace({ "x.txt": "0" })
        ws1.writeFile("a.txt", a)
        ws1.writeFile("b.txt", b)
        ws1.writeFile("c.txt", c)

        const ws2 = new FenixCowfsWorkspace({ "x.txt": "0" })
        ws2.writeFile("c.txt", c)
        ws2.writeFile("a.txt", a)
        ws2.writeFile("b.txt", b)

        expect(ws1.overlaySha256()).toBe(ws2.overlaySha256())
      }
    )
  )

  propTest(
    "overflow-safe /bind slice validation rejects all out-of-range and cell-limit slices",
    property(
      gen.int({ min: -5, max: 300 }),
      gen.int({ min: -5, max: 300 }),
      gen.int({ min: -5, max: 300 }),
      (off, sliceLen, fileLen) => {
        const resExec = fenixNsValidateBindSlice(
          FENIX_CORE_EXEC_VM_V1,
          FENIX_BIND_BYTES,
          off,
          sliceLen,
          fileLen
        )
        const resPack3 = fenixNsValidateBindSlice(
          FENIX_CORE_EXEC_VM_V1,
          FENIX_BIND_BYTES_PACK3,
          off,
          sliceLen,
          fileLen
        )
        const resWasm = fenixNsValidateBindSlice(
          FENIX_CORE_WASM_EXEC_VM_V1_CONST,
          FENIX_BIND_BYTES,
          off,
          sliceLen,
          fileLen
        )

        const boundsValid =
          fileLen >= 0 && off >= 0 && sliceLen >= 0 && off <= fileLen && sliceLen <= fileLen - off
        if (!boundsValid) {
          expect(resExec).toBe("overflow")
          expect(resPack3).toBe("overflow")
          expect(resWasm).toBe("overflow")
        } else {
          expect(resExec).toBe(sliceLen <= 60 ? "ok" : "cell_limit")
          expect(resPack3).toBe(sliceLen <= 180 ? "ok" : "cell_limit")
          expect(resWasm).toBe(sliceLen <= 240 ? "ok" : "cell_limit")
        }
      }
    )
  )

  it("enforces deny-by-default and ro:-by-default mount semantics and dual init/call budgets", () => {
    const ns = new FenixNamespace()
    expect(ns.resolve("repo/README.md", false).status).toBe("denied")
    expect(ns.mount("repo", "repo")).toBe("ok") // bare spec defaults to ro:
    expect(ns.resolve("repo/README.md", false).status).toBe("ok")
    expect(ns.resolve("repo/README.md", true).status).toBe("readonly")
    expect(ns.mount("rw:work", "work")).toBe("ok")
    expect(ns.resolve("work/out.txt", true).status).toBe("ok")
    expect(ns.resolve("work/../etc/passwd", false).status).toBe("bad_path")
    expect(fenixNsParseMountMode("ro:repo")).toBe(FENIX_MOUNT_RO)
    expect(fenixNsParseMountMode("rw:work")).toBe(FENIX_MOUNT_RW)
    expect(fenixNsParseMountMode("xx:bad")).toBe(FENIX_MOUNT_DENY)
    expect(fenixNsPathSafe("a/../b")).toBe("bad_path")
    expect(fenixNsValidateBudgets(1500, 0, 4096, 4096)).toBe("budget_invalid")
    expect(fenixNsValidateBudgets(1500, 250, 8192, 4096)).toBe("ok")
  })

  it("forks K=8 cowfs branches in < 1 ms with 0 disk writes, round-trips .wh/{deletes,renames}, and enforces 1000-hop rename cap", async () => {
    const base: Record<string, string> = {}
    for (let i = 0; i < 256; i++) {
      base[`src/f_${i}.ts`] = `export const v${i} = ${i};\n`
    }
    const ws = new FenixCowfsWorkspace(base)

    const t0 = performance.now()
    for (let k = 0; k < 8; k++) {
      ws.forkBranch(`fast-${k}`)
    }
    const forkElapsedMs = performance.now() - t0
    expect(forkElapsedMs).toBeLessThan(1.0)
    expect(ws.diskWritesCount).toBe(0)

    // Whiteout export/import round-trip (.wh/deletes + .wh/renames)
    ws.deleteFile("src/f_0.ts", "fast-0")
    ws.renameFile("src/f_1.ts", "src/renamed_1.ts", "fast-0")
    const wh = ws.exportWhiteouts("fast-0")
    expect(wh[".wh/deletes"]).toContain("src/f_0.ts")
    expect(wh[".wh/renames"]).toContain("src/renamed_1.ts")

    const ws2 = new FenixCowfsWorkspace(base)
    ws2.importWhiteouts(
      { deletesJson: wh[".wh/deletes"], renamesJson: wh[".wh/renames"] },
      "main"
    )
    expect(ws2.readFile("src/f_0.ts")).toBeUndefined()
    expect(() =>
      ws2.importWhiteouts({ renamesJson: JSON.stringify({ "a.ts": "b.ts", "b.ts": "a.ts" }) })
    ).toThrow(/cycle/i)
    expect(() =>
      ws2.importWhiteouts({ deletesJson: JSON.stringify(["../escape.ts"]) })
    ).toThrow(/Unsafe/i)

    // Cumulative 1000-hop rename chain guard (both base files AND overlay-created files)
    const hopWs = new FenixCowfsWorkspace({ "h0.txt": "seed" })
    for (let h = 0; h < 1000; h++) {
      hopWs.renameFile(`h${h}.txt`, `h${h + 1}.txt`)
    }
    expect(hopWs.readFile("h1000.txt")).toBe("seed")
    expect(() => hopWs.renameFile("h1000.txt", "h1001.txt")).toThrow(/hop limit/i)

    const overlayHopWs = new FenixCowfsWorkspace()
    overlayHopWs.writeFile("ov0.txt", "overlay-seed")
    for (let h = 0; h < 1000; h++) {
      overlayHopWs.renameFile(`ov${h}.txt`, `ov${h + 1}.txt`)
    }
    expect(overlayHopWs.readFile("ov1000.txt")).toBe("overlay-seed")
    expect(() => overlayHopWs.renameFile("ov1000.txt", "ov1001.txt")).toThrow(/hop limit/i)
    expect(() =>
      ws2.importWhiteouts({ deletesJson: JSON.stringify(["src/bad\r\nheader.ts"]) })
    ).toThrow(/Unsafe/i)

    // Lazy materialization increments diskWritesCount ONLY when materializeToDirectory is called
    const os = await import("node:os")
    const path = await import("node:path")
    const fsp = await import("node:fs/promises")
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "fenix-cowfs-mat-"))
    try {
      expect(ws.diskWritesCount).toBe(0)
      const mat = await ws.materializeToDirectory(tmpDir, "fast-0")
      expect(mat.writtenFiles).toBe(255)
      expect(ws.diskWritesCount).toBe(257) // 255 files + .wh/deletes + .wh/renames
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

const FENIX_CORE_WASM_EXEC_VM_V1_CONST = FENIX_CORE_WASM_EXEC_V1
