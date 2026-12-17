import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  LspFrameDecoder,
  LspStdioClient,
  createStdioLspBackend,
  encodeLspFrame
} from "../src/tools/lspStdioClient.ts"
import { SessionLspBridge, createLspTool } from "../src/tools/lspTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
}

/**
 * Writes a real Node.js mock stdio Language Server speaking Content-Length framed
 * JSON-RPC 2.0 across initialize, didOpen, didChange, publishDiagnostics, hover,
 * definition, references, documentSymbol, workspace/symbol, implementation,
 * prepareCallHierarchy, incomingCalls, outgoingCalls, and a slow method for timeout tests.
 */
function writeMockStdioLspServer(scriptPath: string, markerFile?: string): void {
  const markerSnippet = markerFile
    ? `fs.writeFileSync(${JSON.stringify(markerFile)}, "spawned\\n", "utf8");`
    : ""
  fs.writeFileSync(
    scriptPath,
    `
import fs from "node:fs";
${markerSnippet}
let buf = Buffer.alloc(0);
const docs = new Map();
const didChangeVersions = [];

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.from("Content-Length: " + body.byteLength + "\\r\\n\\r\\n", "ascii");
  process.stdout.write(Buffer.concat([header, body]));
}

function publishDiagsFor(uri, text) {
  const diagnostics = [];
  const lines = text.split(/\\r?\\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const idx = lines[i].indexOf("FIXME_ERR");
    if (idx >= 0) {
      diagnostics.push({
        range: { start: { line: i, character: idx }, end: { line: i, character: idx + 9 } },
        severity: 1,
        code: "E042",
        source: "mock-rust-lsp",
        message: "Mock error found on line " + (i + 1)
      });
    }
  }
  send({
    jsonrpc: "2.0",
    method: "textDocument/publishDiagnostics",
    params: { uri, diagnostics }
  });
}

function handleMessage(msg) {
  if (msg.method === "initialize") {
    // Test server-to-client request handling too
    send({ jsonrpc: "2.0", id: 9001, method: "workspace/configuration", params: { items: [{ section: "mock" }] } });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          hoverProvider: true,
          definitionProvider: true,
          implementationProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
          callHierarchyProvider: true
        }
      }
    });
    return;
  }
  if (msg.method === "textDocument/didOpen") {
    const td = msg.params.textDocument;
    docs.set(td.uri, { version: td.version, text: td.text });
    publishDiagsFor(td.uri, td.text);
    return;
  }
  if (msg.method === "textDocument/didChange") {
    const td = msg.params.textDocument;
    const text = msg.params.contentChanges[0].text;
    didChangeVersions.push(td.version);
    docs.set(td.uri, { version: td.version, text });
    publishDiagsFor(td.uri, text);
    return;
  }
  if (msg.method === "textDocument/hover") {
    const uri = msg.params.textDocument.uri;
    const pos = msg.params.position;
    const version = docs.get(uri)?.version ?? 0;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        contents: {
          kind: "markdown",
          value: "\`\`\`rust\\nfn compute_fee(amount: u64) -> u64\\n\`\`\`\\nDoc version=" + version + " pos=" + pos.line + ":" + pos.character
        },
        range: {
          start: { line: pos.line, character: pos.character },
          end: { line: pos.line, character: pos.character + 11 }
        }
      }
    });
    return;
  }
  if (msg.method === "textDocument/definition") {
    const uri = msg.params.textDocument.uri;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          uri,
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 14 } }
        }
      ]
    });
    return;
  }
  if (msg.method === "textDocument/implementation") {
    const uri = msg.params.textDocument.uri;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          targetUri: uri,
          targetRange: { start: { line: 3, character: 0 }, end: { line: 5, character: 1 } },
          targetSelectionRange: { start: { line: 3, character: 4 }, end: { line: 3, character: 15 } }
        }
      ]
    });
    return;
  }
  if (msg.method === "textDocument/references") {
    const uri = msg.params.textDocument.uri;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        { uri, range: { start: { line: 0, character: 7 }, end: { line: 0, character: 18 } } },
        { uri, range: { start: { line: 4, character: 4 }, end: { line: 4, character: 15 } } }
      ]
    });
    return;
  }
  if (msg.method === "textDocument/documentSymbol") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          name: "compute_fee",
          kind: 12,
          range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
          selectionRange: { start: { line: 0, character: 7 }, end: { line: 0, character: 18 } }
        }
      ]
    });
    return;
  }
  if (msg.method === "textDocument/prepareCallHierarchy") {
    const uri = msg.params.textDocument.uri;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          name: "compute_fee",
          kind: 12,
          detail: "crate::billing",
          uri,
          range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
          selectionRange: { start: { line: 0, character: 7 }, end: { line: 0, character: 18 } },
          data: { symbolId: "sym_compute_fee" }
        }
      ]
    });
    return;
  }
  if (msg.method === "callHierarchy/incomingCalls") {
    const item = msg.params.item;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          from: {
            name: "checkout_order",
            kind: 12,
            uri: item.uri,
            range: { start: { line: 3, character: 0 }, end: { line: 5, character: 1 } },
            selectionRange: { start: { line: 3, character: 7 }, end: { line: 3, character: 21 } }
          },
          fromRanges: [{ start: { line: 4, character: 4 }, end: { line: 4, character: 15 } }]
        }
      ]
    });
    return;
  }
  if (msg.method === "callHierarchy/outgoingCalls") {
    const item = msg.params.item;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: [
        {
          to: {
            name: "apply_discount",
            kind: 12,
            uri: item.uri,
            range: { start: { line: 6, character: 0 }, end: { line: 8, character: 1 } },
            selectionRange: { start: { line: 6, character: 7 }, end: { line: 6, character: 21 } }
          },
          fromRanges: [{ start: { line: 1, character: 4 }, end: { line: 1, character: 18 } }]
        }
      ]
    });
    return;
  }
  if (msg.method === "test/hang") {
    // Intentionally never respond to verify timeout enforcement
    return;
  }
  if (msg.method === "exit") {
    process.exit(0);
  }
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const sep = buf.indexOf("\\r\\n\\r\\n");
    if (sep === -1) break;
    const header = buf.subarray(0, sep).toString("ascii");
    const m = /content-length:\\s*(\\d+)/i.exec(header);
    if (!m) {
      buf = buf.subarray(sep + 4);
      continue;
    }
    const len = parseInt(m[1], 10);
    if (buf.byteLength < sep + 4 + len) break;
    const body = buf.subarray(sep + 4, sep + 4 + len).toString("utf8");
    buf = buf.subarray(sep + 4 + len);
    handleMessage(JSON.parse(body));
  }
});
`,
    "utf8"
  )
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 1I — Content-Length JSON-RPC 2.0 LspStdioClient & all 5 new LSP operations", () => {
  it("decodes multi-byte UTF-8, partial chunks, and coalesced Content-Length frames accurately", () => {
    const decoder = new LspFrameDecoder()
    const msg1 = { jsonrpc: "2.0", id: 1, result: { text: "héllo 🚀 日本語" } }
    const msg2 = { jsonrpc: "2.0", id: 2, result: { ok: true } }
    const combined = Buffer.concat([encodeLspFrame(msg1), encodeLspFrame(msg2)])

    // Feed 3 bytes at a time to stress partial header & partial multi-byte body splitting
    const out: Array<unknown> = []
    for (let i = 0; i < combined.byteLength; i += 3) {
      out.push(...decoder.push(combined.subarray(i, i + 3)))
    }
    expect(out).toEqual([msg1, msg2])
  })

  it("executes all 9 LSP ops over stdio JSON-RPC (including didOpen/didChange, publishDiagnostics, hover, goToImplementation, call hierarchy) and enforces timeouts & clean teardown", async () => {
    const ws = makeTempDir("psionic-lsp-stdio-")
    const mockLspScript = path.join(ws, "mock-lsp.mjs")
    writeMockStdioLspServer(mockLspScript)

    const rustFile = path.join(ws, "src", "billing.rs")
    writeFile(
      rustFile,
      [
        "pub fn compute_fee(amount: u64) -> u64 {",
        "    apply_discount(amount)",
        "}",
        "pub fn checkout_order() -> u64 {",
        "    compute_fee(500)",
        "}",
        "fn apply_discount(v: u64) -> u64 {",
        "    v // FIXME_ERR",
        "}"
      ].join("\n") + "\n"
    )

    const backend = createStdioLspBackend({
      id: "mock-rust-analyzer",
      command: process.execPath,
      args: [mockLspScript],
      extensions: [".rs"],
      requestTimeoutMs: 4_000,
      diagnosticsWaitMs: 300
    })
    const bridge = new SessionLspBridge(ws, { externalBackends: [backend] })
    const lspTool = createLspTool(bridge)
    const ctx = { cwd: ws, sessionId: "w1i-lsp", agentId: "main" }

    try {
      // 1. diagnostics via publishDiagnostics on initial didOpen
      const diagOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({ operation: "diagnostics", filePath: "src/billing.rs" }),
          ctx
        )
      )
      expect(diagOut.ok).toBe(true)
      const diagParsed = JSON.parse(diagOut.content) as {
        readonly diagnostics: ReadonlyArray<{ readonly code: string; readonly line: number }>
      }
      expect(diagParsed.diagnostics).toHaveLength(1)
      expect(diagParsed.diagnostics[0]?.code).toBe("E042")
      expect(diagParsed.diagnostics[0]?.line).toBe(8)

      // 2. hover with symbol resolution (1-based line + symbol -> 0-based col)
      const hoverOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "hover",
            filePath: "src/billing.rs",
            line: 5,
            symbol: "compute_fee"
          }),
          ctx
        )
      )
      expect(hoverOut.ok).toBe(true)
      const hoverParsed = JSON.parse(hoverOut.content) as {
        readonly found: boolean
        readonly contents: string
      }
      expect(hoverParsed.found).toBe(true)
      expect(hoverParsed.contents).toContain("fn compute_fee(amount: u64) -> u64")
      expect(hoverParsed.contents).toContain("Doc version=1 pos=4:4")

      // 3. Edit file on disk -> next call triggers didChange (version=2) and clears diagnostic!
      fs.writeFileSync(
        rustFile,
        fs.readFileSync(rustFile, "utf8").replace("FIXME_ERR", "FIXED"),
        "utf8"
      )
      const hoverV2 = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "hover",
            filePath: "src/billing.rs",
            line: 5,
            symbol: "compute_fee"
          }),
          ctx
        )
      )
      expect(JSON.parse(hoverV2.content).contents).toContain("Doc version=2")

      const diagAfterFix = await Effect.runPromise(
        bridge.diagnostics({ paths: ["src/billing.rs"] })
      )
      expect(diagAfterFix.diagnostics).toHaveLength(0)

      // 4. goToImplementation
      const implOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "goToImplementation",
            filePath: "src/billing.rs",
            line: 1,
            symbol: "compute_fee"
          }),
          ctx
        )
      )
      expect(implOut.ok).toBe(true)
      const implParsed = JSON.parse(implOut.content) as {
        readonly implementations: ReadonlyArray<{ readonly filePath: string; readonly startLine: number }>
      }
      expect(implParsed.implementations[0]?.filePath).toBe("src/billing.rs")
      expect(implParsed.implementations[0]?.startLine).toBe(4)

      // 5. prepareCallHierarchy
      const prepOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "prepareCallHierarchy",
            filePath: "src/billing.rs",
            line: 1,
            symbol: "compute_fee"
          }),
          ctx
        )
      )
      expect(prepOut.ok).toBe(true)
      const prepParsed = JSON.parse(prepOut.content) as {
        readonly items: ReadonlyArray<{ readonly name: string; readonly detail?: string }>
      }
      expect(prepParsed.items[0]?.name).toBe("compute_fee")
      expect(prepParsed.items[0]?.detail).toBe("crate::billing")

      // 6. incomingCalls (passing explicit prepared item)
      const incomingOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "incomingCalls",
            item: prepParsed.items[0]
          }),
          ctx
        )
      )
      expect(incomingOut.ok).toBe(true)
      const incomingParsed = JSON.parse(incomingOut.content) as {
        readonly calls: ReadonlyArray<{ readonly from: { readonly name: string } }>
      }
      expect(incomingParsed.calls[0]?.from.name).toBe("checkout_order")

      // 7. outgoingCalls (using ergonomic filePath + line auto-prepare)
      const outgoingOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({
            operation: "outgoingCalls",
            filePath: "src/billing.rs",
            line: 1,
            symbol: "compute_fee"
          }),
          ctx
        )
      )
      expect(outgoingOut.ok).toBe(true)
      const outgoingParsed = JSON.parse(outgoingOut.content) as {
        readonly calls: ReadonlyArray<{ readonly to: { readonly name: string } }>
      }
      expect(outgoingParsed.calls[0]?.to.name).toBe("apply_discount")

      // 8. Clean fallback/error reporting when no stdio server is configured for extension
      writeFile(path.join(ws, "main.go"), "package main\nfunc main() {}\n")
      const unconfiguredOut = await Effect.runPromise(
        lspTool.executeRaw(
          JSON.stringify({ operation: "hover", filePath: "main.go", line: 2 }),
          ctx
        )
      )
      expect(unconfiguredOut.ok).toBe(false)
      expect(unconfiguredOut.content).toContain("no configured stdio LSP server")
      expect(unconfiguredOut.content).toContain("mock-rust-analyzer")
    } finally {
      bridge.dispose()
    }

    // 9. Verify request timeout and clean client dispose directly
    const timeoutClient = new LspStdioClient({
      id: "timeout-check",
      command: process.execPath,
      args: [mockLspScript],
      cwd: ws,
      requestTimeoutMs: 250
    })
    try {
      await timeoutClient.start()
      expect(timeoutClient.isRunning()).toBe(true)
      expect(timeoutClient.isInitialized()).toBe(true)
      await expect(timeoutClient.request("test/hang", {}, 200)).rejects.toThrow(/timed out/)
    } finally {
      timeoutClient.dispose()
      expect(timeoutClient.isRunning()).toBe(false)
    }
  })
})
