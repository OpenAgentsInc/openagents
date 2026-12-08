import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  handleDesktopChatsRequestEffect,
  readAntigravityChatEffect,
  readOpenAgentsChatEffect
} from "../src/node/desktop-chat-history.ts"
import { makeMemoryFileSystem } from "../src/node/effect-filesystem.ts"

describe("desktop-chat-history Effect FileSystem zero-disk tests (#14540)", () => {
  it("lists, searches, reads, and scrubs Antigravity, OpenAgents, and Claude chats with zero disk I/O", async () => {
    const agId = "11111111-2222-3333-4444-555555555555"
    const agTranscript = [
      JSON.stringify({
        type: "USER_INPUT",
        content: "Help me migrate workspaceIndex to Effect FileSystem",
        timestamp: "2026-12-08T10:00:00Z"
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        content: "Sure! Never commit sk-ant-api03-secretvalue12345678901234567890 in tests.",
        timestamp: "2026-12-08T10:01:00Z"
      })
    ].join("\n")

    const oaSession = [
      JSON.stringify({
        type: "session_meta",
        title: "Wave 3 Effect FileSystem Audit",
        sessionName: "oa-w3-session",
        cwd: "/virtual/repo"
      }),
      JSON.stringify({
        type: "message",
        role: "user",
        content: "Audit desktop-chat-history for blocking sync FS calls",
        timestamp: 1_765_188_000_000
      }),
      JSON.stringify({
        type: "message",
        role: "assistant",
        content: "Replaced all 27 fs.*Sync calls with Effect FileSystem and Path.",
        timestamp: 1_765_188_060_000
      })
    ].join("\n")

    const claudeSession = [
      JSON.stringify({
        type: "user",
        cwd: "/virtual/repo",
        timestamp: "2026-12-08T09:00:00Z",
        message: { role: "user", content: "Check Claude JSONL transcript reader" }
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-08T09:01:00Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Verified zero-disk Claude JSONL parsing." }]
        }
      })
    ].join("\n")

    const mem = makeMemoryFileSystem(
      {
        [`/virtual/ag/${agId}/.system_generated/logs/transcript.jsonl`]: agTranscript,
        [`/virtual/ag/${agId}/plan.md`]: "# Migration Plan\nUse Effect FileSystem and Path.",
        "/virtual/oa/session_alpha.ajr": oaSession,
        "/virtual/claude/proj-a/claude-session-1.jsonl": claudeSession
      },
      ["/virtual/ag", "/virtual/oa", "/virtual/claude"]
    )

    const opts = {
      antigravityDir: "/virtual/ag",
      openagentsDir: "/virtual/oa",
      claudeDir: "/virtual/claude"
    }

    const result = await Effect.runPromise(
      Effect.gen(function*() {
        const agChat = yield* readAntigravityChatEffect("/virtual/ag", agId)
        const oaChat = yield* readOpenAgentsChatEffect("/virtual/oa", "session_alpha")
        const listed = yield* handleDesktopChatsRequestEffect(
          { action: "list", source: "all", limit: 10 },
          opts
        )
        const searched = yield* handleDesktopChatsRequestEffect(
          { action: "search", source: "all", query: "Effect FileSystem", limit: 10 },
          opts
        )
        const readClaude = yield* handleDesktopChatsRequestEffect(
          { action: "read", source: "claude", chatId: "claude-session-1" },
          opts
        )
        const rejectedTraversal = yield* handleDesktopChatsRequestEffect(
          { action: "read", chatId: "../../etc/passwd" },
          opts
        )
        return { agChat, oaChat, listed, searched, readClaude, rejectedTraversal }
      }).pipe(Effect.provide(mem.layer))
    )

    expect(result.agChat).not.toBeNull()
    expect(result.agChat?.artifacts).toHaveLength(1)
    expect(result.agChat?.messages[1]?.text).not.toContain("sk-ant-api03-secretvalue")
    expect(result.agChat?.messages[1]?.text).toContain("[REDACTED")

    expect(result.oaChat).not.toBeNull()
    expect(result.oaChat?.chatId).toBe("session_alpha")
    expect(result.oaChat?.messages).toHaveLength(2)

    expect(result.listed.ok).toBe(true)
    if (result.listed.ok && result.listed.action === "list") {
      expect(result.listed.chats.map((c) => c.source).sort()).toEqual([
        "antigravity",
        "claude",
        "openagents"
      ])
    }

    expect(result.searched.ok).toBe(true)
    if (result.searched.ok && result.searched.action === "search") {
      expect(result.searched.hits.length).toBeGreaterThanOrEqual(2)
    }

    expect(result.readClaude.ok).toBe(true)
    if (result.readClaude.ok && result.readClaude.action === "read") {
      expect(result.readClaude.chat.source).toBe("claude")
      expect(result.readClaude.chat.messages).toHaveLength(2)
    }

    expect(result.rejectedTraversal.ok).toBe(false)
    if (!result.rejectedTraversal.ok) {
      expect(result.rejectedTraversal.code).toBe("invalid_chat_id")
    }
  })
})
