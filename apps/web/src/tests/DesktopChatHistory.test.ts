import fs from "node:fs"
import fsp from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import {
  DESKTOP_CHATS_CAPABILITY,
  DESKTOP_CHATS_COMMAND_PREFIX,
  DESKTOP_CHATS_MAX_CHARS,
  DESKTOP_CHATS_MAX_LIMIT,
  handleDesktopChatsRequest,
  isValidAntigravityChatId,
  isValidOpenAgentsChatId,
  parseAntigravityTranscriptJsonl,
  parseDesktopChatsCommand,
  parseOpenAgentsAjrBuffer,
  scrubChatSecrets
} from "@openagentsinc/shared/node/desktop-chat-history.ts"

const require = createRequire(import.meta.url)

/**
 * Builds a syntactically faithful binary AJR1 journal record matching
 * `~/.openagents/coder/sessions/worker-*.ajr`:
 *   magic("AJR1", 4B) + seq(u64 LE, 8B) + turn(u64 LE, 8B) + kind(u8, 1B) +
 *   payloadLen(u32 LE, 4B) + headerHash(32B) + payload + recordHash(32B)
 */
const encodeAjr1Record = (seq: number, turn: number, kind: number, payload: string): Buffer => {
  const payloadBuf = Buffer.from(payload, "utf8")
  const header = Buffer.alloc(57, 0)
  header.write("AJR1", 0, "ascii")
  header.writeBigUInt64LE(BigInt(seq), 4)
  header.writeBigUInt64LE(BigInt(turn), 12)
  header.writeUInt8(kind, 20)
  header.writeUInt32LE(payloadBuf.length, 21)
  const trailer = Buffer.alloc(32, 0xab)
  return Buffer.concat([header, payloadBuf, trailer])
}

describe("Opt-In Read-Only Desktop Chat History (oa-desktop chats)", () => {
  it("deterministically scrubs secrets, tokens, keys, headers, env vars, JWTs, and PEM blocks", () => {
    const raw = [
      "Provider keys sk-proj-abcdefghijklmnop1234567890 and sk-ant-api03-1234567890abcdef",
      "GitHub ghp_1234567890abcdefghij1234567890 and gho_abcdef1234567890abcdef and github_pat_11ABCDEF1234567890_secretvalue",
      "Google AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234",
      "Authorization: Bearer super_secret_bearer_token_value_12345",
      "x-goog-api-key: goog_secret_header_value_999",
      "x-oa-sandbox-token: sandbox_secret_header_value_888",
      "OA_GITHUB_WEBHOOK_SECRET=whsec_super_secret_value_000",
      "OA_DESKTOP_TOKEN=tok_desktop_live_secret_777",
      "JWT eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhY2N0XzEyMyJ9.signature_segment_12345",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestkeymaterial\n-----END RSA PRIVATE KEY-----",
      "Safe prose: discuss Psionic UOp IR lowering and Bearer auth architecture."
    ].join("\n")

    const scrubbed = scrubChatSecrets(raw)

    assert.notInclude(scrubbed, "sk-proj-abcdefghijklmnop")
    assert.notInclude(scrubbed, "sk-ant-api03-1234567890")
    assert.notInclude(scrubbed, "ghp_1234567890")
    assert.notInclude(scrubbed, "gho_abcdef123456")
    assert.notInclude(scrubbed, "github_pat_11ABCDEF")
    assert.notInclude(scrubbed, "AIzaSyAbCdEfGhIjKlMnOp")
    assert.notInclude(scrubbed, "super_secret_bearer_token_value_12345")
    assert.notInclude(scrubbed, "goog_secret_header_value_999")
    assert.notInclude(scrubbed, "sandbox_secret_header_value_888")
    assert.notInclude(scrubbed, "whsec_super_secret_value_000")
    assert.notInclude(scrubbed, "tok_desktop_live_secret_777")
    assert.notInclude(scrubbed, "MIIEpAIBAAKCAQEAtestkeymaterial")
    assert.notInclude(scrubbed, "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhY2N0XzEyMyJ9")

    assert.include(scrubbed, "[REDACTED_SECRET]")
    assert.include(scrubbed, "[REDACTED_GITHUB_TOKEN]")
    assert.include(scrubbed, "[REDACTED_GOOGLE_KEY]")
    assert.include(scrubbed, "Bearer [REDACTED_TOKEN]")
    assert.include(scrubbed, "x-goog-api-key: [REDACTED_HEADER_SECRET]")
    assert.include(scrubbed, "x-oa-sandbox-token: [REDACTED_HEADER_SECRET]")
    assert.include(scrubbed, "OA_GITHUB_WEBHOOK_SECRET=[REDACTED_ENV_SECRET]")
    assert.include(scrubbed, "OA_DESKTOP_TOKEN=[REDACTED_ENV_SECRET]")
    assert.include(scrubbed, "[REDACTED_PRIVATE_KEY]")
    assert.include(scrubbed, "[REDACTED_JWT]")
    assert.include(scrubbed, "Safe prose: discuss Psionic UOp IR lowering and Bearer auth architecture.")
  })

  it("parses Antigravity transcript JSONL + top-level .md artifacts and OpenAgents AJR1 binary + JSONL .ajr files", async () => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-desktop-chats-"))
    const agDir = path.join(tmpRoot, "antigravity-brain")
    const oaDir = path.join(tmpRoot, "openagents-sessions")
    await fsp.mkdir(agDir, { recursive: true })
    await fsp.mkdir(oaDir, { recursive: true })

    try {
      // 1. Antigravity fixture with USER_INPUT, PLANNER_RESPONSE, noisy GENERIC/SYSTEM_MESSAGE, secrets, and a top-level .md artifact
      const agChatId = "11111111-2222-3333-4444-555555555555"
      const agLogsDir = path.join(agDir, agChatId, ".system_generated", "logs")
      await fsp.mkdir(agLogsDir, { recursive: true })
      const agLines = [
        JSON.stringify({
          step_index: 1,
          type: "SYSTEM_MESSAGE",
          content: "Internal huge system prompt that should be skipped"
        }),
        JSON.stringify({
          step_index: 2,
          type: "USER_INPUT",
          created_at: "2026-11-28T10:00:00Z",
          content: "Design Psionic UOp symbolic simplification with Bearer top_secret_bearer_token_abc123"
        }),
        JSON.stringify({
          step_index: 3,
          type: "GENERIC",
          content: "HUGE_RAW_TOOL_DUMP_SHOULD_NOT_APPEAR"
        }),
        JSON.stringify({
          step_index: 4,
          type: "PLANNER_RESPONSE",
          created_at: "2026-11-28T10:01:00Z",
          thinking: "internal reasoning only, no content",
          tool_calls: [{ name: "read_file", args: {} }]
        }),
        JSON.stringify({
          step_index: 5,
          type: "PLANNER_RESPONSE",
          created_at: "2026-11-28T10:02:00Z",
          content: "We can add a bounded rewrite pass in psionic/lib/device/fuse.coax. Avoid leaking ghp_9876543210abcdefghij987654."
        })
      ]
      await fsp.writeFile(path.join(agLogsDir, "transcript.jsonl"), `${agLines.join("\n")}\n`, "utf8")
      await fsp.writeFile(
        path.join(agDir, agChatId, "architecture_plan.md"),
        "# Psionic Fuse Rewrite Plan\n\nBounded epilogue fusion rules using OA_TEST_SECRET=supersecret999.\n",
        "utf8"
      )

      // 2. OpenAgents binary AJR1 fixture (chunked kind=1 request + chunked kind=3 JSON reply + tool output kind=7 skipped)
      const ajrReqJson = JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: "Audit CUDA graph replay on coderos-4080 with AIzaSyTestKey1234567890abcdef1234" }]
          }
        ]
      })
      const ajrReplyJson = JSON.stringify({
        rationale: "checked graph capture",
        reply: "CUDA graph replay benchmark passes with 0 surviving mutants.",
        finished: true
      })
      const ajrBuf = Buffer.concat([
        encodeAjr1Record(
          0,
          0,
          0,
          JSON.stringify({
            profile: "coder-owned-v1",
            session: "psionic-cuda-replay",
            cwd: "/home/dev/openagents"
          })
        ),
        encodeAjr1Record(1, 1, 1, ajrReqJson.slice(0, 40)),
        encodeAjr1Record(2, 1, 1, ajrReqJson.slice(40)),
        encodeAjr1Record(3, 1, 7, "RAW_TOOL_STDOUT_SHOULD_BE_SKIPPED"),
        encodeAjr1Record(4, 1, 3, ajrReplyJson.slice(0, 35)),
        encodeAjr1Record(5, 1, 3, ajrReplyJson.slice(35))
      ])
      const ajrBinPath = path.join(oaDir, "worker-1795752900472830.ajr")
      await fsp.writeFile(ajrBinPath, ajrBuf)

      // 3. OpenAgents JSONL .ajr fixture
      const ajrJsonlPath = path.join(oaDir, "session-jsonl-demo.ajr")
      await fsp.writeFile(
        ajrJsonlPath,
        [
          JSON.stringify({ type: "meta", session: "jsonl-demo", title: "Webhook Status Review" }),
          JSON.stringify({
            role: "user",
            text: "Check status webhook handling with sk-live-1234567890abcdefghij",
            createdAtMs: 1_764_000_000_000
          }),
          JSON.stringify({
            kind: "tool_result",
            text: "SHOULD_SKIP_TOOL_RESULT"
          }),
          JSON.stringify({
            role: "assistant",
            text: "Added CommitStatusWebhookEvent for pending, failure, error, and success.",
            createdAtMs: 1_764_000_010_000
          })
        ].join("\n") + "\n",
        "utf8"
      )

      // 4. Empty & random binary .ajr files must be cleanly ignored
      await fsp.writeFile(path.join(oaDir, "empty-session.ajr"), "")
      await fsp.writeFile(path.join(oaDir, "corrupt-binary.ajr"), Buffer.from([0x00, 0x01, 0x02, 0x00, 0xff]))

      // Set deterministic mtimes so ordering is predictable (newest first)
      const t1 = new Date("2026-11-28T10:02:00Z")
      const t2 = new Date("2026-11-28T11:00:00Z")
      const t3 = new Date("2026-11-28T09:00:00Z")
      await fsp.utimes(path.join(agLogsDir, "transcript.jsonl"), t1, t1)
      await fsp.utimes(path.join(agDir, agChatId, "architecture_plan.md"), t1, t1)
      await fsp.utimes(path.join(agDir, agChatId), t1, t1)
      await fsp.utimes(ajrBinPath, t2, t2)
      await fsp.utimes(ajrJsonlPath, t3, t3)

      const opts = { antigravityDir: agDir, openagentsDir: oaDir }

      // List all -> sorted newest first (worker binary > antigravity > jsonl), empty/binary ignored
      const listRes = handleDesktopChatsRequest({ action: "list", source: "all", limit: 10 }, opts)
      assert.isTrue(listRes.ok)
      if (listRes.ok && listRes.action === "list") {
        assert.strictEqual(listRes.chats.length, 3)
        assert.strictEqual(listRes.chats[0]!.chatId, "worker-1795752900472830")
        assert.strictEqual(listRes.chats[0]!.source, "openagents")
        assert.strictEqual(listRes.chats[1]!.chatId, agChatId)
        assert.strictEqual(listRes.chats[1]!.source, "antigravity")
        assert.strictEqual(listRes.chats[1]!.artifactCount, 1)
        assert.strictEqual(listRes.chats[2]!.chatId, "session-jsonl-demo")
        // Verify scrubbed in summary titles/previews
        assert.notInclude(listRes.chats[0]!.title, "AIzaSyTestKey")
        assert.notInclude(listRes.chats[1]!.title, "top_secret_bearer_token")
        assert.notInclude(listRes.chats[1]!.preview, "ghp_9876543210")
      }

      // Search across both sources (matches transcript and artifact title/body)
      const searchRes = handleDesktopChatsRequest(
        { action: "search", query: "epilogue fusion", source: "all", limit: 5 },
        opts
      )
      assert.isTrue(searchRes.ok)
      if (searchRes.ok && searchRes.action === "search") {
        assert.strictEqual(searchRes.hits.length, 1)
        assert.strictEqual(searchRes.hits[0]!.chatId, agChatId)
        assert.notInclude(searchRes.hits[0]!.matchSnippet, "supersecret999")
      }

      // Read Antigravity chat
      const readAg = handleDesktopChatsRequest(
        { action: "read", chatId: agChatId, source: "antigravity", tail: 10, maxChars: 8_000 },
        opts
      )
      assert.isTrue(readAg.ok)
      if (readAg.ok && readAg.action === "read") {
        assert.strictEqual(readAg.chat.messages.length, 2)
        assert.strictEqual(readAg.chat.messages[0]!.role, "user")
        assert.include(readAg.chat.messages[0]!.text, "Bearer [REDACTED_TOKEN]")
        assert.strictEqual(readAg.chat.messages[1]!.role, "assistant")
        assert.include(readAg.chat.messages[1]!.text, "[REDACTED_GITHUB_TOKEN]")
        assert.notInclude(JSON.stringify(readAg.chat), "HUGE_RAW_TOOL_DUMP")
        assert.strictEqual(readAg.chat.artifacts.length, 1)
        assert.strictEqual(readAg.chat.artifacts[0]!.title, "Psionic Fuse Rewrite Plan")
        assert.notInclude(readAg.chat.artifacts[0]!.excerpt, "supersecret999")
      }

      // Read OpenAgents AJR1 binary chat (accepts both stem and .ajr suffix)
      const readOa = handleDesktopChatsRequest(
        { action: "read", chatId: "worker-1795752900472830.ajr", source: "openagents" },
        opts
      )
      assert.isTrue(readOa.ok)
      if (readOa.ok && readOa.action === "read") {
        assert.strictEqual(readOa.chat.chatId, "worker-1795752900472830")
        assert.strictEqual(readOa.chat.sessionName, "psionic-cuda-replay")
        assert.strictEqual(readOa.chat.messages.length, 2)
        assert.include(readOa.chat.messages[0]!.text, "[REDACTED_GOOGLE_KEY]")
        assert.include(readOa.chat.messages[1]!.text, "0 surviving mutants")
        assert.notInclude(JSON.stringify(readOa.chat), "RAW_TOOL_STDOUT_SHOULD_BE_SKIPPED")
      }

      // Read OpenAgents JSONL .ajr chat
      const readJsonl = handleDesktopChatsRequest(
        { action: "read", chatId: "session-jsonl-demo" },
        opts
      )
      assert.isTrue(readJsonl.ok)
      if (readJsonl.ok && readJsonl.action === "read") {
        assert.strictEqual(readJsonl.chat.source, "openagents")
        assert.strictEqual(readJsonl.chat.messages.length, 2)
        assert.include(readJsonl.chat.messages[0]!.text, "[REDACTED_SECRET]")
        assert.notInclude(JSON.stringify(readJsonl.chat), "SHOULD_SKIP_TOOL_RESULT")
      }

      // Direct parser sanity
      assert.strictEqual(parseAntigravityTranscriptJsonl("not json\n").length, 0)
      assert.isNull(parseOpenAgentsAjrBuffer(Buffer.from([0, 1, 2, 3])))
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("blocks path traversal, illegal chat IDs, symlink escapes, and enforces hard bounds", async () => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-desktop-chats-sec-"))
    const agDir = path.join(tmpRoot, "ag")
    const oaDir = path.join(tmpRoot, "oa")
    const outsideDir = path.join(tmpRoot, "secret-outside")
    await fsp.mkdir(agDir, { recursive: true })
    await fsp.mkdir(oaDir, { recursive: true })
    await fsp.mkdir(outsideDir, { recursive: true })

    try {
      // Seed a secret file outside base dirs and symlink to it from inside agDir and oaDir
      const outsideLogs = path.join(outsideDir, ".system_generated", "logs")
      await fsp.mkdir(outsideLogs, { recursive: true })
      await fsp.writeFile(
        path.join(outsideLogs, "transcript.jsonl"),
        `${JSON.stringify({ type: "USER_INPUT", content: "OUTSIDE_SECRET_DATA" })}\n`
      )
      await fsp.writeFile(
        path.join(outsideDir, "escaped.ajr"),
        `${JSON.stringify({ role: "user", text: "OUTSIDE_AJR_SECRET" })}\n`
      )
      await fsp.symlink(outsideDir, path.join(agDir, "symlink-escape-id"))
      await fsp.symlink(path.join(outsideDir, "escaped.ajr"), path.join(oaDir, "symlink-escape.ajr"))

      // Validator checks
      assert.isFalse(isValidAntigravityChatId("../etc/passwd"))
      assert.isFalse(isValidAntigravityChatId("a/b"))
      assert.isFalse(isValidAntigravityChatId("a\\b"))
      assert.isFalse(isValidAntigravityChatId("ab"))
      assert.isTrue(isValidAntigravityChatId("de5d8df7-e8a7-4185-b650-a98e98db5be5"))

      assert.isFalse(isValidOpenAgentsChatId("../../etc/passwd"))
      assert.isFalse(isValidOpenAgentsChatId(".hidden.ajr"))
      assert.isFalse(isValidOpenAgentsChatId("dir/file.ajr"))
      assert.isTrue(isValidOpenAgentsChatId("worker-1795752900472830.ajr"))
      assert.isTrue(isValidOpenAgentsChatId("worker-1795752900472830"))

      const opts = { antigravityDir: agDir, openagentsDir: oaDir }

      // Path traversal attacks are rejected cleanly with invalid_chat_id
      for (const badId of ["../secret-outside", "../../etc/passwd", "/etc/passwd", "foo/bar", "a\\b"]) {
        const res = handleDesktopChatsRequest({ action: "read", chatId: badId }, opts)
        assert.isFalse(res.ok)
        if (!res.ok) assert.strictEqual(res.code, "invalid_chat_id")
      }

      // Symlink escapes outside baseDir are blocked (return not_found, never read outside data)
      const symAg = handleDesktopChatsRequest(
        { action: "read", chatId: "symlink-escape-id", source: "antigravity" },
        opts
      )
      assert.isFalse(symAg.ok)
      const symOa = handleDesktopChatsRequest(
        { action: "read", chatId: "symlink-escape", source: "openagents" },
        opts
      )
      assert.isFalse(symOa.ok)

      // Hard bounds: limit clamped to <= 30, maxChars clamped to <= 32_000
      const parsedCmd = parseDesktopChatsCommand(
        `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify({ action: "list", limit: 999 })}`
      )
      assert.isTrue(parsedCmd.ok)
      if (parsedCmd.ok && parsedCmd.request.action === "list") {
        assert.strictEqual(parsedCmd.request.limit, DESKTOP_CHATS_MAX_LIMIT)
      }

      const parsedRead = parseDesktopChatsCommand(
        `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify({ action: "read", chatId: "chat-1234", maxChars: 500_000 })}`
      )
      assert.isTrue(parsedRead.ok)
      if (parsedRead.ok && parsedRead.request.action === "read") {
        assert.strictEqual(parsedRead.request.maxChars, DESKTOP_CHATS_MAX_CHARS)
      }

      // Enforce maxChars truncation on large chat read
      const bigChatId = "big-chat-1234"
      const bigLogs = path.join(agDir, bigChatId, ".system_generated", "logs")
      await fsp.mkdir(bigLogs, { recursive: true })
      const manyLines: Array<string> = []
      for (let i = 0; i < 40; i++) {
        manyLines.push(
          JSON.stringify({
            type: i % 2 === 0 ? "USER_INPUT" : "PLANNER_RESPONSE",
            content: `Message #${i}: ${"x".repeat(400)}`
          })
        )
      }
      await fsp.writeFile(path.join(bigLogs, "transcript.jsonl"), `${manyLines.join("\n")}\n`)
      const bounded = handleDesktopChatsRequest(
        { action: "read", chatId: bigChatId, source: "antigravity", tail: 40, maxChars: 1_500 },
        opts
      )
      assert.isTrue(bounded.ok)
      if (bounded.ok && bounded.action === "read") {
        assert.isTrue(bounded.chat.truncated)
        assert.isBelow(bounded.chat.returnedMessages, 10)
        const totalChars = bounded.chat.messages.reduce((acc, m) => acc + m.text.length, 0)
        assert.isAtMost(totalChars, 1_500)
        // Newest turn survives
        assert.include(bounded.chat.messages[bounded.chat.messages.length - 1]!.text, "Message #39")
      }
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("enforces --allow-chat-history / OA_ALLOW_CHAT_HISTORY=1 opt-in in desktop-host-bridge.mjs and never invokes shell", async () => {
    // Verify scripts/desktop-host-bridge.mjs and src/sandbox/oa-desktop.cjs are thin forwarding shims to public/
    const bridgeShim = fs.readFileSync(path.resolve("scripts/desktop-host-bridge.mjs"), "utf8")
    assert.isTrue(bridgeShim.includes("../public/desktop-host-bridge.mjs"))
    assert.isAtMost(bridgeShim.split("\n").length, 50)
    const oaDesktopShim = fs.readFileSync(path.resolve("src/sandbox/oa-desktop.cjs"), "utf8")
    assert.isTrue(oaDesktopShim.includes("../../public/oa-desktop.cjs"))
    assert.isAtMost(oaDesktopShim.split("\n").length, 50)

    // @ts-expect-error ESM script module outside src/
    const bridgeMod = await import("../../public/desktop-host-bridge.mjs")

    // Default opt-in is strictly false
    const defaultArgs = bridgeMod.parseArgs([], {})
    assert.isFalse(defaultArgs.allowChatHistory)
    assert.isTrue(bridgeMod.parseArgs(["--allow-chat-history"], {}).allowChatHistory)
    assert.isTrue(bridgeMod.parseArgs([], { OA_ALLOW_CHAT_HISTORY: "1" }).allowChatHistory)

    // Capability advertisement is strictly gated on allowChatHistory
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-dhb-chats-"))
    const wsDir = path.join(tmpRoot, "workspace")
    const agDir = path.join(tmpRoot, "ag-brain")
    const oaDir = path.join(tmpRoot, "oa-sessions")
    await fsp.mkdir(wsDir, { recursive: true })
    await fsp.mkdir(path.join(agDir, "conv-bridge-1234", ".system_generated", "logs"), { recursive: true })
    await fsp.mkdir(oaDir, { recursive: true })
    await fsp.writeFile(
      path.join(agDir, "conv-bridge-1234", ".system_generated", "logs", "transcript.jsonl"),
      `${JSON.stringify({ type: "USER_INPUT", content: "Bridge opt-in test prompt with ghp_111122223333444455556666" })}\n`
    )

    try {
      const realWs = await fsp.realpath(wsDir)
      const capsOff = bridgeMod.createHostTelemetryCollector([realWs], 2, { allowChatHistory: false })(0)
      const capsOn = bridgeMod.createHostTelemetryCollector([realWs], 2, { allowChatHistory: true })(0)
      assert.notInclude(capsOff, DESKTOP_CHATS_CAPABILITY)
      assert.include(capsOn, DESKTOP_CHATS_CAPABILITY)

      // 1. Disabled host refuses __oa_chats__ in Convex relay with chats_read_disabled and NEVER calls runCommandImpl
      let shellCalled = false
      const disabledMutations: Array<{ fn: string; args: Record<string, unknown> }> = []
      const makeFakeConvex = (cmd: string, cwd: string) => ({
        setAuth: (_fetchToken: unknown, onChange?: (authed: boolean) => void) => {
          queueMicrotask(() => onChange?.(true))
        },
        mutation: async (fnRef: string, args: Record<string, unknown>) => {
          disabledMutations.push({ fn: fnRef, args })
          if (fnRef === "desktop:registerHost") return { hostId: args["hostId"], epoch: 1 }
          if (fnRef === "desktop:issueGrant") return { grantId: "grt_1", epoch: 1 }
          if (fnRef === "desktop:claimExec") {
            return { execId: args["execId"], grantId: "grt_1", epoch: 1, cwd, command: cmd, timeoutMs: 5_000 }
          }
          return { ok: true }
        },
        onUpdate: (_fnRef: string, _args: unknown, cb: (items: Array<Record<string, unknown>>) => void) => {
          queueMicrotask(() =>
            cb([{ execId: "exe_chats_1", grantId: "grt_1", epoch: 1, cwd, command: cmd, timeoutMs: 5_000 }])
          )
          return () => {}
        },
        close: async () => {}
      })

      const listCmd = `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify({ action: "list", source: "antigravity" })}`

      await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs(
          ["--origin", "https://openagents.com", "--token", "tok", "--host-id", "host_chats_off", "--workspace", realWs, "--once"],
          {}
        ),
        {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ token: "jwt", expiresAtMs: Date.now() + 600_000, convexUrl: "https://convex.example" }),
              { status: 200 }
            ),
          createClientImpl: () => makeFakeConvex(listCmd, "/not/an/admitted/workspace"),
          makeFunctionRefImpl: (name: string) => name,
          runCommandImpl: async () => {
            shellCalled = true
            return { status: "completed", exitCode: 0, stdout: "", stderr: "", durationMs: 1 }
          },
          chatHistoryOpts: { antigravityDir: agDir, openagentsDir: oaDir }
        }
      )

      assert.isFalse(shellCalled)
      const refusedMut = disabledMutations.find((m) => m.fn === "desktop:completeExec")
      assert.isDefined(refusedMut)
      assert.strictEqual(refusedMut!.args["status"], "refused")
      assert.strictEqual(refusedMut!.args["refusalCode"], "chats_read_disabled")
      assert.include(String(refusedMut!.args["error"]), "--allow-chat-history")

      // 2. Opted-in host serves __oa_chats__ in-process BEFORE NIP-WS cwd check, returns clean JSON stdout (exitCode 0), scrubs secrets, NEVER calls shell
      disabledMutations.length = 0
      await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs(
          [
            "--origin",
            "https://openagents.com",
            "--token",
            "tok",
            "--host-id",
            "host_chats_on",
            "--workspace",
            realWs,
            "--allow-chat-history",
            "--once"
          ],
          {}
        ),
        {
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ token: "jwt", expiresAtMs: Date.now() + 600_000, convexUrl: "https://convex.example" }),
              { status: 200 }
            ),
          createClientImpl: () => makeFakeConvex(listCmd, "/not/an/admitted/workspace"),
          makeFunctionRefImpl: (name: string) => name,
          runCommandImpl: async () => {
            shellCalled = true
            return { status: "completed", exitCode: 0, stdout: "", stderr: "", durationMs: 1 }
          },
          chatHistoryOpts: { antigravityDir: agDir, openagentsDir: oaDir }
        }
      )

      assert.isFalse(shellCalled)
      const regMut = disabledMutations.find((m) => m.fn === "desktop:registerHost")
      assert.isDefined(regMut)
      assert.include(regMut!.args["capabilities"] as Array<string>, DESKTOP_CHATS_CAPABILITY)

      const okMut = disabledMutations.find((m) => m.fn === "desktop:completeExec")
      assert.isDefined(okMut)
      assert.strictEqual(okMut!.args["status"], "completed")
      assert.strictEqual(okMut!.args["exitCode"], 0)
      const parsedOut = JSON.parse(String(okMut!.args["stdout"])) as {
        ok: boolean
        chats: Array<{ chatId: string; title: string }>
      }
      assert.isTrue(parsedOut.ok)
      assert.strictEqual(parsedOut.chats.length, 1)
      assert.strictEqual(parsedOut.chats[0]!.chatId, "conv-bridge-1234")
      assert.notInclude(parsedOut.chats[0]!.title, "ghp_11112222")
      assert.include(parsedOut.chats[0]!.title, "[REDACTED_GITHUB_TOKEN]")

      // 3. HTTP long-poll relay also enforces opt-in and runs in-process without shell
      const httpSubmitted: Array<Record<string, unknown>> = []
      await bridgeMod.startDesktopHostBridge(
        bridgeMod.parseArgs(
          [
            "--origin",
            "https://openagents.com",
            "--token",
            "tok",
            "--host-id",
            "host_http_chats",
            "--workspace",
            realWs,
            "--http-only",
            "--allow-chat-history",
            "--once"
          ],
          {}
        ),
        {
          fetchImpl: async (url: string, init?: RequestInit) => {
            const pathname = new URL(url).pathname
            if (pathname === "/api/desktop/hosts/register") {
              return new Response(JSON.stringify({ host: { id: "host_http_chats", epoch: 0 } }), { status: 200 })
            }
            if (pathname.endsWith("/grants")) {
              return new Response(JSON.stringify({ grant: { id: "grt_http_1", epoch: 0 } }), { status: 201 })
            }
            if (pathname.endsWith("/poll")) {
              return new Response(
                JSON.stringify({
                  epoch: 0,
                  request: {
                    requestId: "req_http_chats_1",
                    grantId: "grt_http_1",
                    epoch: 0,
                    cwd: "/outside/workspace/still/ok/for/chats",
                    command: listCmd,
                    timeoutMs: 5_000
                  }
                }),
                { status: 200 }
              )
            }
            if (pathname.includes("/results/")) {
              httpSubmitted.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
              return new Response(JSON.stringify({ ok: true }), { status: 200 })
            }
            return new Response("{}", { status: 200 })
          },
          runCommandImpl: async () => {
            shellCalled = true
            return { status: "completed", exitCode: 0, stdout: "", stderr: "", durationMs: 1 }
          },
          chatHistoryOpts: { antigravityDir: agDir, openagentsDir: oaDir }
        }
      )
      assert.isFalse(shellCalled)
      assert.strictEqual(httpSubmitted.length, 1)
      assert.strictEqual(httpSubmitted[0]!["status"], "completed")
      assert.strictEqual(httpSubmitted[0]!["exitCode"], 0)
    } finally {
      await fsp.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("oa-desktop.cjs chats subcommand prefers chats_read hosts, reports actionable errors when disabled, and dispatches __oa_chats__", async () => {
    const oaDesktop = require("../sandbox/oa-desktop.cjs") as {
      parseChatsArgs: (args: Array<string>) => Record<string, unknown>
      selectChatsHost: (hosts: Array<Record<string, unknown>>, selector?: string) => Record<string, unknown>
      runChatsCommand: (
        transport: Record<string, unknown>,
        parsedArgs: Record<string, unknown>,
        deps: Record<string, unknown>
      ) => Promise<{ ok: boolean; status: number; body: Record<string, unknown> }>
    }

    // 1. CLI arg parsing
    const parsedList = oaDesktop.parseChatsArgs(["list", "--source", "antigravity", "--limit", "5", "--json"])
    assert.isTrue(Boolean(parsedList["ok"]))
    assert.deepStrictEqual(parsedList["request"], { action: "list", source: "antigravity", limit: 5 })

    const parsedSearch = oaDesktop.parseChatsArgs(["search", "psionic", "uop", "--limit", "8"])
    assert.isTrue(Boolean(parsedSearch["ok"]))
    assert.deepStrictEqual(parsedSearch["request"], { action: "search", query: "psionic uop", limit: 8 })

    const parsedRead = oaDesktop.parseChatsArgs(["read", "chat-abc-123", "--source", "openagents", "--tail", "10", "--max-chars", "4000"])
    assert.isTrue(Boolean(parsedRead["ok"]))
    assert.deepStrictEqual(parsedRead["request"], {
      action: "read",
      chatId: "chat-abc-123",
      source: "openagents",
      tail: 10,
      maxChars: 4000
    })

    // 2. Host auto-selection prefers an online host advertising chats_read
    const hostWithoutChats = {
      id: "host_linux",
      label: "coderos-4080",
      hostname: "coderos-4080",
      online: true,
      capabilities: ["terminal", "tool:cuda"],
      activeGrants: [{ id: "gr_1", rights: ["terminal"] }]
    }
    const hostWithChats = {
      id: "host_mac",
      label: "ChrisMBP",
      hostname: "chrismbp.lan",
      online: true,
      capabilities: ["terminal", DESKTOP_CHATS_CAPABILITY],
      activeGrants: [{ id: "gr_2", rights: ["terminal"] }]
    }

    const pickedAuto = oaDesktop.selectChatsHost([hostWithoutChats, hostWithChats], undefined)
    assert.isTrue(Boolean(pickedAuto["ok"]))
    assert.strictEqual((pickedAuto["host"] as Record<string, unknown>)["id"], "host_mac")

    // When no online host has chats_read, returns actionable error mentioning --allow-chat-history
    const pickedNone = oaDesktop.selectChatsHost([hostWithoutChats], undefined)
    assert.isFalse(Boolean(pickedNone["ok"]))
    assert.strictEqual(pickedNone["code"], "chats_read_disabled")
    assert.include(String(pickedNone["error"]), "--allow-chat-history")
    assert.include(String(pickedNone["error"]), "coderos-4080")

    // 3. runChatsCommand sends __oa_chats__ payload through sandbox/HTTP transport and decodes JSON stdout
    const sentBodies: Array<Record<string, unknown>> = []
    const transport = {
      mode: "sandbox",
      baseUrl: "http://127.0.0.1:9999",
      headers: { "x-oa-session-secret": "sec" },
      hostsPath: "/local/desktop/hosts",
      execPath: "/local/desktop/exec"
    }
    const res = await oaDesktop.runChatsCommand(transport, parsedList, {
      fetchImpl: async (url: string, init?: RequestInit) => {
        if (url.endsWith("/local/desktop/hosts")) {
          return new Response(JSON.stringify({ hosts: [hostWithoutChats, hostWithChats] }), { status: 200 })
        }
        if (url.endsWith("/local/desktop/exec")) {
          sentBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
          return new Response(
            JSON.stringify({
              ok: true,
              status: "completed",
              exitCode: 0,
              stdout: `${JSON.stringify({ ok: true, action: "list", source: "antigravity", chats: [] })}\n`,
              stderr: ""
            }),
            { status: 200 }
          )
        }
        return new Response("not found", { status: 404 })
      }
    })
    assert.isTrue(res.ok)
    assert.strictEqual(sentBodies.length, 1)
    assert.strictEqual(sentBodies[0]!["hostId"], "host_mac")
    assert.strictEqual(
      sentBodies[0]!["command"],
      `${DESKTOP_CHATS_COMMAND_PREFIX}${JSON.stringify({ action: "list", source: "antigravity", limit: 5 })}`
    )
  })
})
