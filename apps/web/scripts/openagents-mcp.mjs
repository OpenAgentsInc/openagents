#!/usr/bin/env node
// Firm reason: 5 (Thin CLI & ESM module shim forwarding to canonical apps/web/public/openagents-mcp.mjs, #14322).
import path from "node:path"
import readline from "node:readline"
import { handleJsonRpcMessage, resolveMcpConfig } from "../public/openagents-mcp.mjs"

export * from "../public/openagents-mcp.mjs"

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)

if (isDirectRun) {
  const cfg = resolveMcpConfig()
  const writeLine = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
  }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      writeLine({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
      return
    }
    void handleJsonRpcMessage(parsed, cfg, { notify: writeLine }).then((response) => {
      if (response) writeLine(response)
    })
  })
}
