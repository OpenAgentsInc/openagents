// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import http from "node:http"
import type { AddressInfo } from "node:net"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, describe, expect, it } from "vitest"
import {
  checkEditIntegrity,
  estimateTextTokens,
  LspWorkspaceManager,
  normalizeToCanonicalAbsPath,
  OpenAgentsEngine,
  TIER1_STATIC_MAX_TOKENS,
  toCanonicalFileUri
} from "@openagentsinc/agent"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

describe("Lazy Tier-2 `lsp` Namespace & < 50ms TypeScript/Coax EditGround (#14267)", () => {
  it("normalizes file:// URIs & macOS /var -> /private/var symlinks, resolves 1-based { line, symbol } without column math, disambiguates overloaded methods, and enforces 10 MiB cap", async () => {
    const rawWs = makeTempDir("oa-lsp-unit-ws-")
    fs.writeFileSync(
      path.join(rawWs, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          allowImportingTsExtensions: true
        }
      }),
      "utf8"
    )
    fs.mkdirSync(path.join(rawWs, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(rawWs, "src", "billing.ts"),
      [
        "export interface BillingStep {",
        "  execute(amountCents: number): string",
        "}",
        "export class StripeBillingStep implements BillingStep {",
        "  execute(amountCents: number): string {",
        "    return `stripe:${amountCents}`",
        "  }",
        "}"
      ].join("\n") + "\n",
      "utf8"
    )
    fs.writeFileSync(
      path.join(rawWs, "src", "unrelated_cache.ts"),
      [
        "export class CacheEvictionJob {",
        "  execute(ttlSec: number): number {",
        "    return ttlSec * 1000",
        "  }",
        "}",
        "export const runCache = (job: CacheEvictionJob) => job.execute(30)"
      ].join("\n") + "\n",
      "utf8"
    )
    fs.writeFileSync(
      path.join(rawWs, "src", "checkout.ts"),
      [
        'import type { BillingStep } from "./billing.ts"',
        "export function chargeOrder(step: BillingStep): string {",
        "  const badType: number = step.execute(4999)",
        "  return String(badType)",
        "}"
      ].join("\n") + "\n",
      "utf8"
    )
    fs.writeFileSync(
      path.join(rawWs, "src", "policy.coax"),
      [
        "pub proc verify_budget(limit_cents: int) -> bool {",
        "  return limit_cents > 0;",
        "}",
        "pub proc run_gate() -> bool {",
        "  return verify_budget(500);",
        "}"
      ].join("\n") + "\n",
      "utf8"
    )

    // Verify branded symlink + file:// URI canonicalization
    const viaSymlink = normalizeToCanonicalAbsPath("src/billing.ts", rawWs)
    const viaFileUri = normalizeToCanonicalAbsPath(
      pathToFileURL(path.join(rawWs, "src", "billing.ts")).href,
      rawWs
    )
    expect(viaSymlink).toBe(viaFileUri)
    expect(toCanonicalFileUri(viaSymlink).startsWith("file://")).toBe(true)

    const mgr = new LspWorkspaceManager()
    try {
      // Lazy startup: 0 services before first call
      expect(mgr.getActiveServiceCount()).toBe(0)

      // 1. Definition lookup via `file://` URI + 1-based `{ line, symbol }` (zero column math!)
      const defRes = mgr.definition(rawWs, {
        filePath: pathToFileURL(path.join(rawWs, "src", "checkout.ts")).href,
        line: 3,
        symbol: "execute"
      })
      expect(mgr.getActiveServiceCount()).toBe(1)
      expect(defRes.definitions.some((d) => d.filePath === "src/billing.ts" && d.startLine === 2)).toBe(true)

      // 2. Semantic references disambiguate `BillingStep.execute` from `CacheEvictionJob.execute`!
      const refRes = mgr.references(rawWs, {
        filePath: "src/billing.ts",
        line: 2,
        symbol: "execute"
      })
      const refFiles = refRes.references.map((r) => `${r.filePath}:${r.line}`)
      expect(refFiles).toContain("src/billing.ts:2")
      expect(refFiles).toContain("src/billing.ts:5")
      expect(refFiles).toContain("src/checkout.ts:3")
      expect(refFiles.some((f) => f.startsWith("src/unrelated_cache.ts"))).toBe(false)

      // 3. Incremental TypeScript diagnostics catch `TS2322` (`string` not assignable to `number`)
      const diagRes = await mgr.diagnostics(rawWs, { paths: ["src/checkout.ts"], severity: "error" })
      expect(diagRes.diagnostics.length).toBeGreaterThanOrEqual(1)
      expect(diagRes.diagnostics[0]?.file).toBe("src/checkout.ts")
      expect(diagRes.diagnostics[0]?.line).toBe(3)
      expect(diagRes.diagnostics[0]?.code).toBe("TS2322")

      // 4. Document & workspace symbols across TypeScript + Coax
      const docSyms = mgr.symbols(rawWs, { filePath: "src/billing.ts" })
      expect(docSyms.symbols.some((s) => s.name === "BillingStep")).toBe(true)
      expect(docSyms.symbols.some((s) => s.name === "StripeBillingStep")).toBe(true)

      const coaxSyms = mgr.symbols(rawWs, { query: "verify_budget" })
      expect(coaxSyms.symbols.some((s) => s.filePath === "src/policy.coax" && s.name === "verify_budget")).toBe(true)

      const coaxRefs = mgr.references(rawWs, {
        filePath: "src/policy.coax",
        line: 1,
        symbol: "verify_budget"
      })
      expect(coaxRefs.references).toHaveLength(2)

      // 5. Enforce 10 MiB file-size cap
      const hugePath = path.join(rawWs, "src", "huge.ts")
      fs.writeFileSync(hugePath, Buffer.alloc(10 * 1024 * 1024 + 64, 0x20))
      expect(() =>
        mgr.definition(rawWs, { filePath: "src/huge.ts", line: 1, symbol: "x" })
      ).toThrow(/exceeds 10 MiB LSP file-size cap/)
    } finally {
      mgr.dispose()
      expect(mgr.getActiveServiceCount()).toBe(0)
      expect(mgr.getActiveProcessCount()).toBe(0)
    }
  })

  it("catches .ts / .tsx syntax errors in < 50ms during checkEditIntegrity while preserving batch-edit guidance", () => {
    const ws = makeTempDir("oa-ts-editground-ws-")
    const brokenTs = path.join(ws, "broken.tsx")
    fs.writeFileSync(
      brokenTs,
      "export function Widget(props: { label: string }) {\n  return <div>{props.label\n}\n",
      "utf8"
    )
    const t0 = performance.now()
    const warn = checkEditIntegrity(ws, "broken.tsx")
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(50)
    expect(warn).toContain("Edit Integrity WARNING: TypeScript syntax error in broken.tsx")
    expect(warn).toContain("finish coupled file edits before running full test suite")

    const cleanTs = path.join(ws, "clean.ts")
    fs.writeFileSync(
      cleanTs,
      "export const add = (a: number, b: number): number => a + b\n",
      "utf8"
    )
    const t1 = performance.now()
    expect(checkEditIntegrity(ws, "clean.ts")).toBeNull()
    expect(performance.now() - t1).toBeLessThan(50)
  })

  it("discovers and invokes Tier-2 lsp.* via OpenAgentsEngine with 0 static Tier-1 tool tokens, 0 prefix invalidations, and full teardown on close()", async () => {
    const ws = makeTempDir("oa-lsp-engine-ws-")
    const cfgDir = makeTempDir("oa-lsp-engine-cfg-")
    fs.writeFileSync(
      path.join(ws, "math.ts"),
      [
        "export interface Adder {",
        "  compute(x: number): number",
        "}",
        "export const runAdder = (a: Adder): number => a.compute(41)"
      ].join("\n") + "\n",
      "utf8"
    )

    const capturedBodies: Array<Record<string, unknown>> = []
    let step = 0

    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      capturedBodies.push(body)
      step += 1

      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      const frame = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({
          id: `lsp-step-${step}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "google/gemini-4-neon",
          choices: [{ index: 0, delta, finish_reason: finish }]
        })}\n\n`

      if (step === 1) {
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "lsp_discover",
                type: "function",
                function: {
                  name: "get_dynamic_tools",
                  arguments: JSON.stringify({ namespace: "lsp" })
                }
              },
              {
                index: 1,
                id: "lsp_refs_call",
                type: "function",
                function: {
                  name: "call_dynamic_tool",
                  arguments: JSON.stringify({
                    namespace: "lsp",
                    toolName: "references",
                    arguments: { filePath: "math.ts", line: 2, symbol: "compute" }
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else if (step === 2) {
        // Introduce deliberate TS syntax error via `write` to verify inline EditGround warning in `execute.after`!
        res.write(
          frame({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "write_broken_ts",
                type: "function",
                function: {
                  name: "write",
                  arguments: JSON.stringify({
                    path: "broken_helper.ts",
                    content: "export const bad = (n: number => n + 1\n"
                  })
                }
              }
            ]
          })
        )
        res.write(frame({}, "tool_calls"))
      } else {
        res.write(frame({ role: "assistant", content: "LSP and EditGround verified." }))
        res.write(frame({}, "stop"))
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as AddressInfo).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      harness: { gitSnapshot: false, faithCheck: false }
    })

    try {
      expect(engine.getActiveLspServiceCount()).toBe(0)
      await engine.sendPrompt("Inspect compute references via lsp and check broken_helper.ts.")
      await engine.waitForIdle()

      expect(engine.getActiveLspServiceCount()).toBe(1)

      // 0 static `lsp_*` tools in Tier-1 `event.tools`
      for (const b of capturedBodies) {
        const toolsStr = JSON.stringify(b["tools"] ?? [])
        expect(toolsStr).not.toContain("lsp_diagnostics")
        expect(toolsStr).not.toContain("lsp_references")
        expect(estimateTextTokens(toolsStr.length)).toBeLessThanOrEqual(TIER1_STATIC_MAX_TOKENS)
      }

      // Step 2 received `lsp` discovery schemas + semantic references on `math.ts:2` & `math.ts:4`
      const step2Str = JSON.stringify(capturedBodies[1])
      expect(step2Str).toContain("diagnostics")
      expect(step2Str).toContain("definition")
      expect(step2Str).toContain("references")
      expect(step2Str).toContain("symbols")
      expect(step2Str).toContain("math.ts")

      // Step 3 received `< 50ms` TypeScript EditGround syntax warning in `execute.after`!
      const step3Str = JSON.stringify(capturedBodies[2])
      expect(step3Str).toContain("Edit Integrity WARNING: TypeScript syntax error in broken_helper.ts")

      const diag = engine.getHarnessDiagnostics()
      expect(diag.editGroundWarnings).toBe(1)
      expect(diag.prefixInvalidations).toBe(0)
    } finally {
      await engine.close()
      expect(engine.getActiveLspServiceCount()).toBe(0)
      expect(engine.getActiveLspProcessCount()).toBe(0)
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 30_000)
})
