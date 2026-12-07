// Firm reason: 6 (Vitest suite verifying enrolled Desktop host consult_read handler, secret scrubbing, redactedFields, and maxRows cap, #14386).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { handleEnrolledDesktopConsultRead } from "./mcp/proConsultReadHandler.ts"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("handleEnrolledDesktopConsultRead (#14386)", () => {
  it("refuses when allowConsultRead is disabled and enforces redactedFields + maxRows + secret scrubbing when enabled", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-consult-"))
    cleanupDirs.push(tmpRoot)

    const chat1Dir = path.join(tmpRoot, "session_arch_001")
    const chat2Dir = path.join(tmpRoot, "session_arch_002")
    fs.mkdirSync(chat1Dir, { recursive: true })
    fs.mkdirSync(chat2Dir, { recursive: true })

    fs.writeFileSync(
      path.join(chat1Dir, "webhook_notes.md"),
      "# Webhook Retry Notes\nUse exponential backoff (base 2s) for billing webhooks. internalRate=195 and key sk-proj-99887766554433221100.\n"
    )
    fs.writeFileSync(
      path.join(chat2Dir, "webhook_dlq.md"),
      "# Webhook DLQ Notes\nRoute dead-letter events after 5 retries. internalRate=210.\n"
    )

    const refused = handleEnrolledDesktopConsultRead(
      { action: "search", query: "webhook" },
      { allowConsultRead: false },
      { antigravityDir: tmpRoot, openagentsDir: path.join(tmpRoot, "empty-oa") }
    )
    expect(refused.ok).toBe(false)
    expect(refused.refused).toBe(true)
    expect(refused.refusalCode).toBe("chats_read_disabled")

    const allowed = handleEnrolledDesktopConsultRead(
      { action: "search", query: "retries", limit: 10 },
      {
        allowConsultRead: true,
        redactedFields: ["internalRate"],
        maxRows: 1
      },
      { antigravityDir: tmpRoot, openagentsDir: path.join(tmpRoot, "empty-oa") }
    )
    expect(allowed.ok).toBe(true)
    expect(allowed.refused).toBe(false)
    expect(allowed.redactedFieldCount).toBeGreaterThanOrEqual(1)
    expect(allowed.response?.ok).toBe(true)
    if (allowed.response?.ok && allowed.response.action === "search") {
      expect(allowed.response.hits.length).toBe(1)
      const hit = allowed.response.hits[0]!
      expect(hit.matchSnippet).toContain("internalRate=[REDACTED]")
      expect(hit.matchSnippet).not.toContain("195")
      expect(hit.matchSnippet).not.toContain("210")
      expect(hit.matchSnippet).not.toContain("sk-proj-99887766554433221100")
    }
  })
})
