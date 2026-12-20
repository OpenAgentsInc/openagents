import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { LEAN_CORE_TOOL_NAMES } from "../src/systemone/toolSurface.ts"
import {
  LSP_TOOL_NAME,
  MAX_LSP_DIAGNOSTICS_PER_FILE,
  MAX_LSP_DIAGNOSTICS_TOTAL,
  SessionLspBridge,
  boundLspDiagnostics,
  createLspTool,
  formatLspDiagnosticsBlock,
  type ExternalLspBackend,
  type LspDiagnosticItem
} from "../src/tools/lspTools.ts"

const tempDirs: Array<string> = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempTsWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-lsp-test-"))
  tempDirs.push(dir)
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        allowImportingTsExtensions: true
      }
    }),
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "src", "billing.ts"),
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
    path.join(dir, "src", "unrelated_cache.ts"),
    [
      "export class CacheEvictionJob {",
      "  execute(ttlSec: number): number {",
      "    return ttlSec * 1000",
      "  }",
      "}",
      "export const runCache = (job: CacheEvictionJob): number => job.execute(30)"
    ].join("\n") + "\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "src", "checkout.ts"),
    [
      'import type { BillingStep } from "./billing.ts"',
      "export function chargeOrder(step: BillingStep): string {",
      "  const receipt: string = step.execute(4999)",
      "  return receipt",
      "}"
    ].join("\n") + "\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "src", "policy.coax"),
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
  return dir
}

function createMockSseResponse(lines: ReadonlyArray<string>): Response {
  const payload = `${lines.join("\n\n")}\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const mockEndpoint: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "openai/gpt-5.4"
}

describe("Psionic Code LSP tool & passive post-edit diagnostics (#14750)", () => {
  it("stays strictly lazy until first LSP call or supported edit and disposes cleanly", async () => {
    const ws = makeTempTsWorkspace()
    const bridge = new SessionLspBridge(ws)

    expect(bridge.isInitialized()).toBe(false)
    expect(bridge.getActiveServiceCount()).toBe(0)
    expect(bridge.isDisposed()).toBe(false)

    // Unsupported file extensions must NOT initialize any language service
    const mdRes = await Effect.runPromise(bridge.collectPassivePostEditDiagnostics("README.md"))
    expect(mdRes.supported).toBe(false)
    expect(mdRes.formattedBlock).toBeUndefined()
    expect(bridge.isInitialized()).toBe(false)
    expect(bridge.getActiveServiceCount()).toBe(0)

    // First real LSP call lazily creates the TS project service
    const syms = await Effect.runPromise(bridge.symbols({ filePath: "src/billing.ts" }))
    expect(syms.symbols.some((s) => s.name === "BillingStep")).toBe(true)
    expect(bridge.isInitialized()).toBe(true)
    expect(bridge.getActiveServiceCount()).toBe(1)

    // Dispose tears down cleanly and is idempotent
    bridge.dispose()
    expect(bridge.isInitialized()).toBe(false)
    expect(bridge.getActiveServiceCount()).toBe(0)
    expect(bridge.isDisposed()).toBe(true)
    bridge.dispose()
    expect(bridge.getActiveServiceCount()).toBe(0)
  })

  it("supports diagnostics, definition, references, and symbols on a real TypeScript + Coax project", async () => {
    const ws = makeTempTsWorkspace()
    // Introduce a real TS2322 type error in src/checkout.ts
    fs.writeFileSync(
      path.join(ws, "src", "checkout.ts"),
      [
        'import type { BillingStep } from "./billing.ts"',
        "export function chargeOrder(step: BillingStep): string {",
        "  const badType: number = step.execute(4999)",
        "  return String(badType)",
        "}"
      ].join("\n") + "\n",
      "utf8"
    )

    const bridge = new SessionLspBridge(ws)
    const lspTool = createLspTool(bridge)
    const ctx = { cwd: ws, sessionId: "lsp-test", agentId: "main" }

    try {
      expect(lspTool.name).toBe(LSP_TOOL_NAME)
      expect(lspTool.readOnly).toBe(true)
      expect(lspTool.concurrencySafe).toBe(true)
      expect(lspTool.destructive).toBe(false)
      expect(lspTool.isReadOnly()).toBe(true)
      expect(lspTool.isConcurrencySafe()).toBe(true)

      // 1. diagnostics
      const diagOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({ operation: "diagnostics", paths: ["src/checkout.ts"], severity: "error" }),
          ctx
        )
      )
      expect(diagOut.ok).toBe(true)
      const diagParsed = JSON.parse(diagOut.content) as {
        readonly diagnostics: ReadonlyArray<LspDiagnosticItem>
        readonly totalCount: number
      }
      expect(diagParsed.diagnostics.length).toBeGreaterThanOrEqual(1)
      expect(diagParsed.diagnostics[0]?.file).toBe("src/checkout.ts")
      expect(diagParsed.diagnostics[0]?.line).toBe(3)
      expect(diagParsed.diagnostics[0]?.code).toBe("TS2322")

      // 2. definition (using file:// URI + 1-based line & symbol)
      const defOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "definition",
            filePath: pathToFileURL(path.join(ws, "src", "checkout.ts")).href,
            line: 3,
            symbol: "execute"
          }),
          ctx
        )
      )
      expect(defOut.ok).toBe(true)
      const defParsed = JSON.parse(defOut.content) as {
        readonly definitions: ReadonlyArray<{ readonly filePath: string; readonly startLine: number }>
      }
      expect(
        defParsed.definitions.some((d) => d.filePath === "src/billing.ts" && d.startLine === 2)
      ).toBe(true)

      // 3. references (semantically disambiguates BillingStep.execute from CacheEvictionJob.execute)
      const refOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "references",
            filePath: "src/billing.ts",
            line: 2,
            symbol: "execute"
          }),
          ctx
        )
      )
      expect(refOut.ok).toBe(true)
      const refParsed = JSON.parse(refOut.content) as {
        readonly references: ReadonlyArray<{ readonly filePath: string; readonly line: number }>
      }
      const refLocs = refParsed.references.map((r) => `${r.filePath}:${r.line}`)
      expect(refLocs).toContain("src/billing.ts:2")
      expect(refLocs).toContain("src/billing.ts:5")
      expect(refLocs).toContain("src/checkout.ts:3")
      expect(refLocs.some((loc) => loc.startsWith("src/unrelated_cache.ts"))).toBe(false)

      // 4. symbols (document outline + workspace query across TS and Coax)
      const docSymsOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({ operation: "symbols", filePath: "src/billing.ts" }),
          ctx
        )
      )
      expect(docSymsOut.ok).toBe(true)
      const docSyms = JSON.parse(docSymsOut.content) as {
        readonly symbols: ReadonlyArray<{ readonly name: string; readonly filePath: string }>
      }
      expect(docSyms.symbols.some((s) => s.name === "BillingStep")).toBe(true)
      expect(docSyms.symbols.some((s) => s.name === "StripeBillingStep")).toBe(true)

      const coaxSymsOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({ operation: "symbols", query: "verify_budget" }),
          ctx
        )
      )
      expect(coaxSymsOut.ok).toBe(true)
      const coaxSyms = JSON.parse(coaxSymsOut.content) as {
        readonly symbols: ReadonlyArray<{ readonly name: string; readonly filePath: string }>
      }
      expect(
        coaxSyms.symbols.some((s) => s.filePath === "src/policy.coax" && s.name === "verify_budget")
      ).toBe(true)

      // 5. Rejects workspace-escaping paths
      const escapeOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({ operation: "diagnostics", filePath: "../../etc/passwd" }),
          ctx
        )
      )
      expect(escapeOut.ok).toBe(false)
      expect(escapeOut.content).toMatch(/escapes workspace root/)
    } finally {
      bridge.dispose()
    }
  })

  it("collects passive post-edit diagnostics, deduplicates unchanged digests, and re-emits when diagnostics change", async () => {
    const ws = makeTempTsWorkspace()
    const bridge = new SessionLspBridge(ws)
    const checkoutPath = path.join(ws, "src", "checkout.ts")

    try {
      // Clean file emits nothing
      const clean = await Effect.runPromise(bridge.collectPassivePostEditDiagnostics("src/checkout.ts"))
      expect(clean.supported).toBe(true)
      expect(clean.diagnostics).toHaveLength(0)
      expect(clean.formattedBlock).toBeUndefined()

      // Introduce TS2322 type error
      fs.writeFileSync(
        checkoutPath,
        [
          'import type { BillingStep } from "./billing.ts"',
          "export function chargeOrder(step: BillingStep): string {",
          "  const bad: number = step.execute(4999)",
          "  return String(bad)",
          "}"
        ].join("\n") + "\n",
        "utf8"
      )
      const firstErr = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/checkout.ts")
      )
      expect(firstErr.supported).toBe(true)
      expect(firstErr.deduplicated).toBe(false)
      expect(firstErr.diagnostics.some((d) => d.code === "TS2322")).toBe(true)
      expect(firstErr.formattedBlock).toContain("<lsp_diagnostics")
      expect(firstErr.formattedBlock).toContain("TS2322")
      expect(firstErr.formattedBlock).toContain("</lsp_diagnostics>")

      // Repeat check with unchanged diagnostics is deduplicated
      const repeatErr = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/checkout.ts")
      )
      expect(repeatErr.supported).toBe(true)
      expect(repeatErr.deduplicated).toBe(true)
      expect(repeatErr.formattedBlock).toBeUndefined()

      // Changing diagnostics (adding a second error) emits a fresh block
      fs.writeFileSync(
        checkoutPath,
        [
          'import type { BillingStep } from "./billing.ts"',
          "export function chargeOrder(step: BillingStep): string {",
          "  const bad: number = step.execute(4999)",
          "  const alsoBad: boolean = bad",
          "  return String(alsoBad)",
          "}"
        ].join("\n") + "\n",
        "utf8"
      )
      const changedErr = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/checkout.ts")
      )
      expect(changedErr.deduplicated).toBe(false)
      expect(changedErr.diagnostics.length).toBeGreaterThanOrEqual(2)
      expect(changedErr.formattedBlock).toContain("<lsp_diagnostics")

      // Fixing errors clears stored digest so a later re-introduction reports again
      fs.writeFileSync(
        checkoutPath,
        [
          'import type { BillingStep } from "./billing.ts"',
          "export function chargeOrder(step: BillingStep): string {",
          "  return step.execute(4999)",
          "}"
        ].join("\n") + "\n",
        "utf8"
      )
      const fixed = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/checkout.ts")
      )
      expect(fixed.diagnostics).toHaveLength(0)
      expect(fixed.formattedBlock).toBeUndefined()

      fs.writeFileSync(
        checkoutPath,
        [
          'import type { BillingStep } from "./billing.ts"',
          "export function chargeOrder(step: BillingStep): string {",
          "  const bad: number = step.execute(4999)",
          "  return String(bad)",
          "}"
        ].join("\n") + "\n",
        "utf8"
      )
      const reintroduced = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/checkout.ts")
      )
      expect(reintroduced.deduplicated).toBe(false)
      expect(reintroduced.formattedBlock).toContain("TS2322")
    } finally {
      bridge.dispose()
    }
  })

  it("strictly bounds formatted diagnostics to <= 15/file and <= 40 total", () => {
    const many: Array<LspDiagnosticItem> = []
    for (let f = 0; f < 5; f += 1) {
      for (let i = 0; i < 20; i += 1) {
        many.push({
          file: `src/file_${f}.ts`,
          line: i + 1,
          col: 1,
          severity: "error",
          code: "TS2322",
          message: `Synthetic error ${i + 1}`
        })
      }
    }
    const bounded = boundLspDiagnostics(many)
    expect(bounded.diagnostics.length).toBe(MAX_LSP_DIAGNOSTICS_TOTAL)
    expect(bounded.totalCount).toBe(100)
    expect(bounded.truncated).toBe(true)

    const countsByFile = new Map<string, number>()
    for (const d of bounded.diagnostics) {
      countsByFile.set(d.file, (countsByFile.get(d.file) ?? 0) + 1)
    }
    for (const count of countsByFile.values()) {
      expect(count).toBeLessThanOrEqual(MAX_LSP_DIAGNOSTICS_PER_FILE)
    }

    const block = formatLspDiagnosticsBlock(many)
    expect(block).toContain(`count="${MAX_LSP_DIAGNOSTICS_TOTAL}"`)
    expect(block).toContain('truncated="true"')
    expect(block).toContain("capped at 15/file, 40 total")
  })

  it("wires `lsp` into ChatSession dynamically (outside lean core 6) and appends deduplicated passive `<lsp_diagnostics>` after edit/write", async () => {
    const ws = makeTempTsWorkspace()
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      ws,
      undefined,
      {
        persistGoal: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      // `lsp` is registered in getTools(), kept out of LEAN_CORE_TOOL_NAMES, and stays lazy
      expect(LEAN_CORE_TOOL_NAMES).not.toContain("lsp")
      expect(session.getTools().some((t) => t.name === "lsp")).toBe(true)
      expect(session.getLspBridge().isInitialized()).toBe(false)

      // Turn 1: unrelated prompt stays lean (no `lsp` in wire tools, still lazy!)
      const seenWireToolNames: Array<ReadonlyArray<string>> = []
      const seenToolResults: Array<string> = []
      let requestIndex = 0

      const mockFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
          readonly messages?: ReadonlyArray<{
            readonly role: string
            readonly content: string
            readonly tool_call_id?: string
          }>
        }
        seenWireToolNames.push((body.tools ?? []).map((t) => t.function.name))
        for (const msg of body.messages ?? []) {
          if (msg.role === "tool" && msg.tool_call_id) {
            seenToolResults.push(`${msg.tool_call_id}:${msg.content}`)
          }
        }
        requestIndex += 1

        if (requestIndex === 1) {
          // Turn 1: simple reply with no edits
          return createMockSseResponse([
            `data: ${JSON.stringify({ choices: [{ delta: { content: "Ready." }, finish_reason: "stop" }] })}`,
            "data: [DONE]"
          ])
        }
        if (requestIndex === 2) {
          // Turn 2 Round 1: read src/checkout.ts before editing (read-before-edit invariant)
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_read_checkout",
                        type: "function",
                        function: {
                          name: "read",
                          arguments: JSON.stringify({ filePath: "src/checkout.ts" })
                        }
                      }
                    ]
                  }
                }
              ]
            })}`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
            "data: [DONE]"
          ])
        }
        if (requestIndex === 3) {
          // Turn 2 Round 2: edit src/checkout.ts introducing a TS2322 error
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_edit_err",
                        type: "function",
                        function: {
                          name: "edit",
                          arguments: JSON.stringify({
                            filePath: "src/checkout.ts",
                            oldString: "  const receipt: string = step.execute(4999)\n  return receipt",
                            newString: "  const receipt: number = step.execute(4999)\n  return String(receipt)"
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })}`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
            "data: [DONE]"
          ])
        }
        if (requestIndex === 4) {
          // Turn 2 Round 3: edit a trailing comment without changing the TS2322 diagnostic
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_edit_same_err",
                        type: "function",
                        function: {
                          name: "edit",
                          arguments: JSON.stringify({
                            filePath: "src/checkout.ts",
                            oldString: "  return String(receipt)\n}",
                            newString: "  return String(receipt)\n}\n// trailing note"
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })}`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Done." }, finish_reason: "stop" }] })}`,
          "data: [DONE]"
        ])
      }

      // Idle turn does NOT attach `lsp` in lean mode and does NOT start TS language service
      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Say hello", { fetchImpl: mockFetch }))
      )
      expect(seenWireToolNames[0]).not.toContain("lsp")
      expect(session.getLspBridge().isInitialized()).toBe(false)

      // Turn asking about diagnostics/references dynamically attaches `lsp` even in lean mode,
      // and edit introducing TS2322 appends `<lsp_diagnostics>` once then deduplicates on repeat!
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Update checkout.ts and check type diagnostics", {
            fetchImpl: mockFetch
          })
        )
      )
      expect(
        seenWireToolNames[1]?.includes("lsp") ||
          (seenWireToolNames[1]?.includes("call_dynamic_tool") &&
            session.getTools().some((t) => t.name === "lsp"))
      ).toBe(true)
      expect(session.getLspBridge().isInitialized()).toBe(true)

      const firstToolMsg = seenToolResults.find((m) => m.startsWith("call_edit_err:"))
      expect(firstToolMsg).toBeDefined()
      expect(firstToolMsg).toContain("<lsp_diagnostics")
      expect(firstToolMsg).toContain("TS2322")

      const secondToolMsg = seenToolResults.find((m) => m.startsWith("call_edit_same_err:"))
      expect(secondToolMsg).toBeDefined()
      expect(secondToolMsg).not.toContain("<lsp_diagnostics")
    } finally {
      session.disposeLsp()
      expect(session.getLspBridge().isInitialized()).toBe(false)
      expect(session.getLspBridge().getActiveServiceCount()).toBe(0)
    }
  })

  it("supports ExternalLspBackend extension seam (e.g. pyright) for explicit and passive diagnostics + teardown", async () => {
    const ws = makeTempTsWorkspace()
    fs.writeFileSync(path.join(ws, "script.py"), "x: int = 'oops'\n", "utf8")

    let backendDisposed = false
    const mockPyright: ExternalLspBackend = {
      id: "pyright",
      extensions: [".py"],
      command: ["pyright-langserver", "--stdio"],
      supportsFile: (fp) => fp.endsWith(".py"),
      diagnostics: () =>
        Effect.succeed({
          diagnostics: [
            {
              file: "script.py",
              line: 1,
              col: 10,
              severity: "error",
              code: "reportAssignmentType",
              message: "Type 'Literal[\"oops\"]' is not assignable to declared type 'int'"
            }
          ],
          totalCount: 1,
          truncated: false
        }),
      dispose: () => {
        backendDisposed = true
      }
    }

    const bridge = new SessionLspBridge(ws, { externalBackends: [mockPyright] })
    expect(bridge.supportsPassiveDiagnostics("script.py")).toBe(true)

    const passive = await Effect.runPromise(bridge.collectPassivePostEditDiagnostics("script.py"))
    expect(passive.supported).toBe(true)
    expect(passive.formattedBlock).toContain("<lsp_diagnostics")
    expect(passive.formattedBlock).toContain("reportAssignmentType")
    // TS language service was never needed for a `.py` file!
    expect(bridge.isInitialized()).toBe(false)

    bridge.dispose()
    expect(backendDisposed).toBe(true)
  })

  it("emits passive `<lsp_diagnostics>` after `write` introduces a TS error and skips host LSP when container-bound", async () => {
    const ws = makeTempTsWorkspace()
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      ws,
      undefined,
      {
        persistGoal: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      const seenToolResults: Array<string> = []
      let reqCount = 0
      const mockFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly messages?: ReadonlyArray<{
            readonly role: string
            readonly content: string
            readonly tool_call_id?: string
          }>
        }
        for (const msg of body.messages ?? []) {
          if (msg.role === "tool" && msg.tool_call_id) {
            seenToolResults.push(`${msg.tool_call_id}:${msg.content}`)
          }
        }
        reqCount += 1
        if (reqCount === 1) {
          return createMockSseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_write_err",
                        type: "function",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({
                            filePath: "src/broken.ts",
                            content: 'export const count: number = "not-a-number"\n'
                          })
                        }
                      }
                    ]
                  }
                }
              ]
            })}`,
            `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}`,
            "data: [DONE]"
          ])
        }
        return createMockSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "Wrote file." }, finish_reason: "stop" }] })}`,
          "data: [DONE]"
        ])
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Create src/broken.ts", { fetchImpl: mockFetch }))
      )

      const writeMsg = seenToolResults.find((m) => m.startsWith("call_write_err:"))
      expect(writeMsg).toBeDefined()
      expect(writeMsg).toContain("<lsp_diagnostics")
      expect(writeMsg).toContain("TS2322")

      // When container-bound, `lsp` is excluded from wire tools
      const seenContainerTools: Array<ReadonlyArray<string>> = []
      const containerFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          readonly tools?: ReadonlyArray<{ readonly function: { readonly name: string } }>
        }
        seenContainerTools.push((body.tools ?? []).map((t) => t.function.name))
        return createMockSseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" }, finish_reason: "stop" }] })}`,
          "data: [DONE]"
        ])
      }
      session.bindContainer({
        containerName: "tb-mock",
        containerWorkdir: "/app",
        taskSlug: "mock-task",
        dockerBin: "docker",
        dockerHost: null,
        hostMirrorDir: ws,
        launcherDir: ws
      })
      session.setToolSurfaceMode("all")
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Check lsp diagnostics inside container", { fetchImpl: containerFetch })
        )
      )
      expect(seenContainerTools[0]).not.toContain("lsp")
    } finally {
      session.disposeLsp()
    }
  })
})
