import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  CLAUDE_CODE_CLEANUP_PERIOD_DAYS,
  importForeignConversationsToDir,
  scanLocalSessions
} from "./scanner.ts"

const tmpDirs: Array<string> = []

afterEach(async () => {
  for (const d of tmpDirs.splice(0)) {
    await fsp.rm(d, { recursive: true, force: true }).catch(() => {})
  }
})

describe("Foreign-agent local discovery & ATIF-v2.0 importer (#14980)", () => {
  it("discovers Claude Code (~/.claude/projects) with 30-day reaper countdown and Hermes sessions", async () => {
    const fakeHome = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-foreign-scan-"))
    tmpDirs.push(fakeHome)

    // 1. Seed a Claude Code session modified 22 days ago (reaps in 8 days!)
    const claudeDir = path.join(fakeHome, ".claude", "projects", "-Users-dev-repo")
    await fsp.mkdir(claudeDir, { recursive: true })
    const claudeFile = path.join(claudeDir, "claude-session-1.jsonl")
    const claudeLines = [
      JSON.stringify({ type: "user", message: { role: "user", content: "Fix bug in parser.ts" } }),
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          model: "claude-sonnet",
          content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "parser.ts" } }]
        }
      }),
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "export const parse = () => {}" }]
        }
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "pnpm test" } }]
        }
      }),
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t2", content: "PASS 12/12" }]
        }
      }),
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: "Fixed and verified." } })
    ].join("\n")
    await fsp.writeFile(claudeFile, `${claudeLines}\n`, "utf8")
    const nowMs = Date.now()
    const agedSec = (nowMs - 22 * 86_400_000) / 1000
    await fsp.utimes(claudeFile, agedSec, agedSec)

    // 2. Seed a Hermes session
    const hermesDir = path.join(fakeHome, ".hermes", "sessions")
    await fsp.mkdir(hermesDir, { recursive: true })
    const hermesFile = path.join(hermesDir, "hermes-session-9.jsonl")
    const hermesLines = [
      JSON.stringify({ role: "user", content: "Optimize SQL query" }),
      JSON.stringify({
        role: "assistant",
        content: "",
        tool_calls: [{ id: "h1", function: { name: "read", arguments: '{"path":"db.sql"}' } }]
      }),
      JSON.stringify({ role: "tool", tool_call_id: "h1", content: "SELECT * FROM traces" }),
      JSON.stringify({
        role: "assistant",
        content: "",
        tool_calls: [{ id: "h2", function: { name: "bash", arguments: '{"command":"sqlite3 db"}' } }]
      }),
      JSON.stringify({ role: "tool", tool_call_id: "h2", content: "0.4ms" }),
      JSON.stringify({ role: "assistant", content: "Indexed query runs in 0.4ms." })
    ].join("\n")
    await fsp.writeFile(hermesFile, `${hermesLines}\n`, "utf8")

    const scanned = await scanLocalSessions({
      homeDir: fakeHome,
      traceSellerDir: path.join(fakeHome, ".openagents", "trace-seller"),
      nowMs,
      includeForeign: true
    })

    const claudeHit = scanned.find((c) => c.sessionId === "claude-session-1")
    expect(claudeHit).toBeDefined()
    expect(claudeHit!.eligible).toBe(true)
    expect(claudeHit!.expiresInDays).toBe(CLAUDE_CODE_CLEANUP_PERIOD_DAYS - 22)

    const hermesHit = scanned.find((c) => c.sessionId === "hermes-session-9")
    expect(hermesHit).toBeDefined()
    expect(hermesHit!.sourceHarness).toBe("hermes")
    expect(hermesHit!.eligible).toBe(true)
  })

  it("imports a multi-conversation ChatGPT conversations.json archive into canonical ATIF-v2.0 files", async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-foreign-import-"))
    tmpDirs.push(tmp)

    const srcFile = path.join(tmp, "conversations.json")
    const outDir = path.join(tmp, "out")
    const archive = [
      {
        conversation_id: "cg-1",
        title: "Build script fix",
        current_node: "n5",
        mapping: {
          n1: { id: "n1", parent: null, children: ["n2"], message: { author: { role: "user" }, content: { content_type: "text", parts: ["Fix build.sh"] } } },
          n2: { id: "n2", parent: "n1", children: ["n3"], message: { author: { role: "assistant" }, recipient: "python", content: { content_type: "code", text: "open('build.sh').read()" } } },
          n3: { id: "n3", parent: "n2", children: ["n4"], message: { author: { role: "tool" }, content: { content_type: "execution_output", text: "set -euo pipefail" } } },
          n4: { id: "n4", parent: "n3", children: ["n5"], message: { author: { role: "assistant" }, recipient: "python", content: { content_type: "code", text: "print('ok')" } } },
          n5: { id: "n5", parent: "n4", children: [], message: { author: { role: "assistant" }, recipient: "all", content: { content_type: "text", parts: ["Fixed quoting in build.sh."] } } }
        }
      },
      {
        conversation_id: "cg-2",
        title: "Short hello",
        current_node: "m2",
        mapping: {
          m1: { id: "m1", parent: null, children: ["m2"], message: { author: { role: "user" }, content: { content_type: "text", parts: ["Hi"] } } },
          m2: { id: "m2", parent: "m1", children: [], message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["Hello!"] } } }
        }
      }
    ]
    await fsp.writeFile(srcFile, JSON.stringify(archive), "utf8")

    const res = await importForeignConversationsToDir({ inputPath: srcFile, outputDir: outDir })
    expect(res.filesRead).toBe(1)
    expect(res.imported).toHaveLength(2)
    expect(res.imported[0]!.sourceHarness).toBe("chatgpt")
    expect(res.imported[0]!.eligible).toBe(true)

    // Verify the imported directory is immediately scannable by scanLocalSessions
    const scanned = await scanLocalSessions({
      sessionDirs: [outDir],
      traceSellerDir: path.join(tmp, "ts")
    })
    expect(scanned.some((s) => s.eligible && s.sourceHarness === "chatgpt")).toBe(true)
  })
})
