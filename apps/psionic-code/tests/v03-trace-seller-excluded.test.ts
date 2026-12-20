import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { traceSellerCapabilities } from "#capabilities/trace-seller"
import { walletCapabilities } from "#capabilities/wallet"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { createTuiSessionStore } from "../src/tui/state/sessionStore.ts"
import { formatFooterRight } from "../src/tui/layout.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("pre-v0.5 strict Trace Seller & Spark Wallet exclusion + single-line turn notice gate", () => {
  it("keeps traceSellerCapabilities and walletCapabilities disabled and exposes zero slash commands, tools, or sats footer badges in < 0.5 builds", () => {
    expect(traceSellerCapabilities.traceSellerEnabled).toBe(false)
    expect(traceSellerCapabilities.getBuiltinSlashCommands()).toEqual([])
    expect(walletCapabilities.walletEnabled).toBe(false)
    expect(walletCapabilities.getBuiltinSlashCommands()).toEqual([])
    expect(walletCapabilities.handleSlashCommand("balance")).toBeUndefined()

    const commandNames = BUILTIN_COMMANDS.map((c) => c.name)
    expect(commandNames).not.toContain("trace-seller")
    expect(commandNames).not.toContain("sell-traces")
    expect(commandNames).not.toContain("wallet")
    expect(formatFooterRight(true)).toContain("enter steer")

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
        expect(toolNames.some((n) => n.startsWith("wallet_"))).toBe(false)
      } finally {
        session.close()
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("updates turn notice parts in-place (1 single line) instead of stacking consecutive notice spam", () => {
    const store = createTuiSessionStore()
    store.beginTurn({ turnId: "t-single-notice", turnNumber: 1, prompt: "who are you" })
    store.appendNoticePart("t-single-notice", "Loading prompt · 12.7k tokens…", "#888888")
    store.appendNoticePart("t-single-notice", "Reading prompt · 8% (1.0k / 12.7k tokens)", "#888888")
    store.appendNoticePart("t-single-notice", "Reading prompt · 16% (2.0k / 12.7k tokens)", "#888888")

    const turn = store.getTurn("t-single-notice")
    const notices = (turn?.parts ?? []).filter((p) => p.kind === "notice")
    expect(notices).toHaveLength(1)
    expect(notices[0]?.kind === "notice" ? notices[0].content : "").toBe(
      "Reading prompt · 16% (2.0k / 12.7k tokens)"
    )
  })
})
