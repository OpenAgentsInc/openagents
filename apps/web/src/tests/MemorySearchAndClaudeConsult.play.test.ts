// Firm reason: 1 (Unit & HtmlPlay verification for #14492: Personal Memory UI, Org Knowledge Search, Disclosure Policy UI, and Claude Code JSONL consult history).
// @vitest-environment happy-dom
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "@effect/vitest"
import { handleDesktopChatsRequest } from "@openagentsinc/shared/node/desktop-chat-history.ts"

const tmpDirs: Array<string> = []
afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Personal Memory, Org Semantic Search, Disclosure Policy UI & Claude Code Consult (#14492)", () => {
  it("scans, searches, reads, and scrubs secrets from Claude Code ~/.claude/projects/**/*.jsonl transcripts", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-claude-consult-"))
    tmpDirs.push(tmp)
    const claudeDir = path.join(tmp, ".claude", "projects")
    const projDir = path.join(claudeDir, "-Users-evan-work-arena-os")
    fs.mkdirSync(projDir, { recursive: true })
    const sessionFile = path.join(projDir, "sess-gibson-launch-1.jsonl")
    const lines = [
      JSON.stringify({
        type: "user",
        cwd: "/Users/evan/work/arena-os",
        timestamp: "2026-12-07T14:00:00.000Z",
        message: { role: "user", content: "What did we decide about Toast POS vs valet for Gibson?" }
      }),
      JSON.stringify({
        type: "assistant",
        cwd: "/Users/evan/work/arena-os",
        timestamp: "2026-12-07T14:00:10.000Z",
        message: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "Decision: ship Toast POS before SXSW and defer valet to summer. Secret token sk-proj-1234567890abcdefghijklmnop must stay scrubbed."
            }
          ]
        }
      })
    ]
    fs.writeFileSync(sessionFile, lines.join("\n"), "utf8")

    const opts = {
      antigravityDir: path.join(tmp, "empty-ag"),
      openagentsDir: path.join(tmp, "empty-oa"),
      claudeDir
    }

    const listed = handleDesktopChatsRequest({ action: "list", source: "claude", limit: 10 }, opts)
    expect(listed.ok).toBe(true)
    if (listed.ok && listed.action === "list") {
      expect(listed.chats).toHaveLength(1)
      expect(listed.chats[0]!.source).toBe("claude")
      expect(listed.chats[0]!.chatId).toBe("sess-gibson-launch-1")
    }

    const searched = handleDesktopChatsRequest(
      { action: "search", source: "all", query: "Toast POS", limit: 10 },
      opts
    )
    expect(searched.ok).toBe(true)
    if (searched.ok && searched.action === "search") {
      expect(searched.hits).toHaveLength(1)
      expect(searched.hits[0]!.source).toBe("claude")
      expect(searched.hits[0]!.matchSnippet).toContain("Toast POS")
    }

    const read = handleDesktopChatsRequest(
      { action: "read", source: "claude", chatId: "sess-gibson-launch-1" },
      opts
    )
    expect(read.ok).toBe(true)
    if (read.ok && read.action === "read") {
      expect(read.chat.messages).toHaveLength(2)
      expect(read.chat.messages[1]!.text).not.toContain("sk-proj-1234567890abcdefghijklmnop")
    }
  })
})
