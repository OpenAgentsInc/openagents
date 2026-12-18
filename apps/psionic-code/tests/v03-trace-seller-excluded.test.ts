import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("v0.2 and v0.3 strict Trace Seller exclusion gate", () => {
  it("keeps traceSellerCapabilities disabled and exposes zero slash commands or tools in v0.2/v0.3", () => {
    expect(traceSellerCapabilities.traceSellerEnabled).toBe(false)
    expect(traceSellerCapabilities.getBuiltinSlashCommands()).toEqual([])

    const commandNames = BUILTIN_COMMANDS.map((c) => c.name)
    expect(commandNames).not.toContain("trace-seller")
    expect(commandNames).not.toContain("sell-traces")

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-v03-excl-"))
    try {
      const session = new ChatSession(
        LOCAL_ENDPOINT,
        undefined,
        [],
        "local",
        undefined,
        undefined,
        tmpDir,
        undefined,
        { homeDir: tmpDir, bare: true }
      )
      try {
        expect(session.getTraceSellerHost()).toBeUndefined()
        const toolNames = session.getTools().map((t) => t.name)
        expect(toolNames.some((n) => n.startsWith("trace_seller_"))).toBe(false)
        expect(toolNames.some((n) => n.startsWith("spark_wallet_"))).toBe(false)
      } finally {
        session.close()
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
