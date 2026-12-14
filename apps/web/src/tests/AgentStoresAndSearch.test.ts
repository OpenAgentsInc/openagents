// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  ConversationSearchIndex,
  evictUnpinnedSessionStores,
  OpenAgentsEngine,
  PersistentAgentFileStore,
  resolvePersonalStoreFilesDir,
  resolvePersonalStoreRoot,
  resolveProjectTranscriptsDir,
  resolveSessionStoreFilesDir,
  writeSanitizedTranscriptMirror
} from "@openagentsinc/agent"

const cleanupDirs: Array<string> = []

const makeTempDir = (prefix: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(d)
  return d
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const d = cleanupDirs.pop()!
    fs.rmSync(d, { recursive: true, force: true })
  }
})

describe("Persistent Agent File Stores & SQLite FTS5 Conversation Search (#14256)", () => {
  it("enforces SQLite trigger quotas, optimistic base_etag concurrency, fail-closed secret sync gating, and pin-lease LRU eviction", () => {
    const tmp = makeTempDir("oa-agent-stores-")
    const storesRoot = path.join(tmp, "stores")
    const personalRoot = resolvePersonalStoreRoot("user-42", storesRoot)

    const store = new PersistentAgentFileStore({
      storeRoot: personalRoot,
      quotaBytes: 4_096 // 4 KiB tight quota to verify SQLite BEFORE INSERT / BEFORE UPDATE triggers
    })

    try {
      // 1. Clean write + optimistic base_etag round-trip
      const w1 = store.writeFile({
        relPath: "runbooks/deploy.md",
        content: "# Deploy Runbook\nVerify canary metrics before promoting.\n"
      })
      expect(w1.ok).toBe(true)
      if (!w1.ok) throw new Error("expected w1 ok")
      expect(w1.syncBlockedSecret).toBeNull()
      expect(store.getLiveBytes()).toBe(w1.sizeBytes)

      // Stale base_etag fails with structured conflict notice without clobbering disk
      const conflict = store.writeFile({
        relPath: "runbooks/deploy.md",
        content: "Concurrent overwrite attempt",
        baseEtag: '"sha256:stale:10"'
      })
      expect(conflict.ok).toBe(false)
      if (!conflict.ok) {
        expect(conflict.reason).toBe("etag_conflict")
        expect(conflict.currentEtag).toBe(w1.etag)
      }
      expect(fs.readFileSync(w1.absPath, "utf8")).toContain("Verify canary metrics")

      // Matching base_etag succeeds and updates live_bytes atomically via AFTER UPDATE trigger
      const w2 = store.writeFile({
        relPath: "runbooks/deploy.md",
        content: "# Deploy Runbook v2\nVerify canary metrics and rollback plan.\n",
        baseEtag: w1.etag
      })
      expect(w2.ok).toBe(true)
      if (!w2.ok) throw new Error("expected w2 ok")
      expect(store.getLiveBytes()).toBe(w2.sizeBytes)

      // 2. SQLite BEFORE INSERT trigger rejects writes exceeding quotaBytes without partial file creation
      const overQuota = store.writeFile({
        relPath: "huge/dump.txt",
        content: "Q".repeat(5_000)
      })
      expect(overQuota.ok).toBe(false)
      if (!overQuota.ok) {
        expect(overQuota.reason).toBe("quota_exceeded")
      }
      expect(fs.existsSync(path.join(store.filesDir, "huge/dump.txt"))).toBe(false)
      expect(store.getLiveBytes()).toBe(w2.sizeBytes)

      // 3. Fail-closed secret scanner blocks secret-bearing files from prepareCloudSyncBatch()
      const secretWrite = store.writeFile({
        relPath: "notes/temp-debug.md",
        content: "Debug note containing Bearer oa_at_secret_token_998877665544332211"
      })
      expect(secretWrite.ok).toBe(true)
      if (secretWrite.ok) {
        expect(secretWrite.syncBlockedSecret).toBeTruthy()
      }

      const syncBatch = store.prepareCloudSyncBatch()
      expect(syncBatch.uploadable.map((u) => u.relPath)).toEqual(["runbooks/deploy.md"])
      expect(syncBatch.blockedSecrets.map((b) => b.relPath)).toEqual(["notes/temp-debug.md"])
    } finally {
      store.close()
    }

    // 4. Pin-lease aware LRU eviction keeps pinned session stores and evicts oldest unpinned ones
    const sPinned = new PersistentAgentFileStore({
      storeRoot: path.join(storesRoot, "sessions", "sess-pinned-oldest")
    })
    sPinned.writeFile({ relPath: "plan.md", content: "Pinned active session" })
    sPinned.acquirePin("window-1", 60_000)
    sPinned.close()

    const sOldUnpinned = new PersistentAgentFileStore({
      storeRoot: path.join(storesRoot, "sessions", "sess-unpinned-old")
    })
    sOldUnpinned.writeFile({ relPath: "old.md", content: "Old unpinned" })
    sOldUnpinned.close()
    const oldTs = (Date.now() - 120_000) / 1000
    fs.utimesSync(path.join(storesRoot, "sessions", "sess-unpinned-old", ".sync", "index.sqlite"), oldTs, oldTs)

    const sNewUnpinned = new PersistentAgentFileStore({
      storeRoot: path.join(storesRoot, "sessions", "sess-unpinned-new")
    })
    sNewUnpinned.writeFile({ relPath: "new.md", content: "Recent unpinned" })
    sNewUnpinned.close()

    const evicted = evictUnpinnedSessionStores({
      storesRoot,
      maxUnpinnedStores: 1
    })
    expect(evicted).toHaveLength(1)
    expect(evicted[0]).toContain("sess-unpinned-old")
    expect(fs.existsSync(path.join(storesRoot, "sessions", "sess-pinned-oldest"))).toBe(true)
    expect(fs.existsSync(path.join(storesRoot, "sessions", "sess-unpinned-new"))).toBe(true)
  })

  it("writes sanitized .jsonl transcript mirrors with zero secret/media leakage and searches 550+ conversations in < 25ms via FTS5", () => {
    const tmp = makeTempDir("oa-conv-search-")
    const projectsRoot = path.join(tmp, "projects")
    const wsRoot = path.join(tmp, "repo-alpha")
    const dbPath = path.join(tmp, "search", "conversations.db")

    const rawFakeBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==".repeat(
        3
      )
    const mainMirror = writeSanitizedTranscriptMirror({
      workspaceRoot: wsRoot,
      conversationId: "conv-main-001",
      projectsRoot,
      entries: [
        { role: "system", text: "TOP_SECRET_SYSTEM_PROMPT_SHOULD_BE_OMITTED" },
        {
          role: "user",
          text: `Investigate Merkle subtree hashing with token ghp_1234567890abcdefghijklmnopqrstuvwx and data:image/png;base64,${rawFakeBase64}`
        },
        {
          role: "assistant",
          text: "Implemented incremental Merkle root verification.",
          thought_signature: "SHOULD_NEVER_BE_SERIALIZED",
          toolCalls: [{ name: "edit", arguments: { path: "src/merkle.ts", apiKey: "sk-proj-1234567890abcdefghijkl" } }]
        }
      ]
    })

    const subMirror = writeSanitizedTranscriptMirror({
      workspaceRoot: wsRoot,
      conversationId: "conv-main-001",
      subagentId: "ses_sub_worker_99",
      projectsRoot,
      entries: [
        { role: "user", text: "Audit subagent worker boundaries." },
        { role: "assistant", text: "Subagent verified all boundary invariants." }
      ]
    })

    expect(fs.existsSync(mainMirror.transcriptPath)).toBe(true)
    expect(fs.existsSync(subMirror.transcriptPath)).toBe(true)
    expect(subMirror.transcriptPath).toContain(path.join("transcripts", "subagents", "ses_sub_worker_99.jsonl"))
    if (process.platform !== "win32") {
      expect(fs.statSync(mainMirror.transcriptPath).mode & 0o777).toBe(0o600)
    }

    const rawMainJsonl = fs.readFileSync(mainMirror.transcriptPath, "utf8")
    expect(rawMainJsonl).not.toContain("TOP_SECRET_SYSTEM_PROMPT_SHOULD_BE_OMITTED")
    expect(rawMainJsonl).not.toContain("SHOULD_NEVER_BE_SERIALIZED")
    expect(rawMainJsonl).not.toContain("ghp_1234567890")
    expect(rawMainJsonl).not.toContain("sk-proj-1234567890")
    expect(rawMainJsonl).not.toContain("iVBORw0KGgo")
    expect(rawMainJsonl).toContain("[REDACTED_SECRET]")
    expect(rawMainJsonl).toContain("[omitted-base64-media]")

    const index = new ConversationSearchIndex(dbPath)
    try {
      // Seed 550 synthetic local + cloud conversations
      const syntheticBatch = Array.from({ length: 550 }, (_, i) => {
        const isTarget = i === 317
        return {
          id: `conv-synth-${i}`,
          source: (i % 2 === 0 ? "local" : "cloud") as "local" | "cloud",
          workspaceRoot: i % 3 === 0 ? wsRoot : path.join(tmp, "other-repo"),
          title: isTarget
            ? "Speculative watermark compaction cutover design"
            : `Engineering discussion #${i}: module router and telemetry pipeline`,
          branch: isTarget ? "feat/speculative-watermark" : "main",
          body: isTarget
            ? "Implemented two-watermark startRatio 0.78 and persistRatio 0.91 cutover with role-provenance guard."
            : `Routine build log analysis for component_${i % 40} and handler_${i} across test shards.`,
          transcriptPath: isTarget ? mainMirror.transcriptPath : `/tmp/transcript-${i}.jsonl`,
          updatedAt: 1_700_000_000_000 + i * 1_000
        }
      })

      const firstSync = index.upsertBatch(syntheticBatch)
      expect(firstSync.total).toBe(550)
      expect(firstSync.reindexedCount).toBe(550)

      // Incremental content_fingerprint fast-path: re-indexing identical 550 rows skips 100% of FTS5 writes!
      const secondSync = index.upsertBatch(syntheticBatch)
      expect(secondSync.reindexedCount).toBe(0)

      // Mutating a single conversation re-indexes ONLY that 1 row
      const modifiedBatch = syntheticBatch.map((item, idx) =>
        idx === 12 ? { ...item, body: `${item.body} Updated with Zstd level-3 framing.` } : item
      )
      const thirdSync = index.upsertBatch(modifiedBatch)
      expect(thirdSync.reindexedCount).toBe(1)

      // Warm up statement cache once, then assert < 25ms ranked search across 550 conversations
      index.search({ query: "router telemetry" })

      const hitRes = index.search({
        query: "speculative watermark persistRatio",
        limit: 5
      })
      expect(hitRes.elapsedMs).toBeLessThan(25)
      expect(hitRes.count).toBe(1)
      expect(hitRes.results[0]?.conversationId).toBe("conv-synth-317")
      expect(hitRes.results[0]?.source).toBe("cloud")
      expect(hitRes.results[0]?.snippet).toContain("[persistRatio]")

      const zstdRes = index.search({
        query: "Zstd level 3 framing",
        source: "local",
        limit: 5
      })
      expect(zstdRes.elapsedMs).toBeLessThan(25)
      expect(zstdRes.results[0]?.conversationId).toBe("conv-synth-12")
    } finally {
      index.close()
    }
  })

  it("mounts session & personal stores under OA_AGENT_CONFINE_CWD=1, indexes local + cloud conversations, and executes search_conversations end-to-end", async () => {
    const tmp = makeTempDir("oa-14256-e2e-")
    const wsDir = path.join(tmp, "ws")
    const storesDir = path.join(tmp, "stores")
    const sessionsDir = path.join(tmp, "sessions")
    const projectsDir = path.join(tmp, "projects")
    const searchDbPath = path.join(tmp, "search", "conversations.db")
    fs.mkdirSync(wsDir, { recursive: true })

    // Pre-create another session's store file to verify cross-session store confinement
    const foreignSessionFiles = resolveSessionStoreFilesDir("sess-other-foreign", storesDir)
    fs.mkdirSync(foreignSessionFiles, { recursive: true })
    const foreignStoreFile = path.join(foreignSessionFiles, "private.md")
    fs.writeFileSync(foreignStoreFile, "FOREIGN_SESSION_STORE_PRIVATE", "utf8")

    const prevConfine = process.env["OA_AGENT_CONFINE_CWD"]
    process.env["OA_AGENT_CONFINE_CWD"] = "1"

    let turnPhase: "sessionA" | "sessionB" = "sessionA"
    let sessionBStep = 0
    const sessionBCaptured: Array<Record<string, unknown>> = []
    let mountedSessionStore = ""
    let mountedPersonalStore = ""
    let discoveredTranscriptPath = ""

    const mockServer = http.createServer((req, res) => {
      let body = ""
      req.on("data", (c) => {
        body += String(c)
      })
      req.on("end", () => {
        const parsed = JSON.parse(body) as Record<string, unknown>
        res.writeHead(200, { "Content-Type": "text/event-stream" })
        const writeSse = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)

        if (turnPhase === "sessionA") {
          writeSse({
            id: "chatcmpl-a1",
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  content:
                    "Architecture decision recorded: use MERKLE_SUBTREE_BEACON_9042 for incremental workspace indexing."
                },
                finish_reason: null
              }
            ]
          })
          writeSse({
            id: "chatcmpl-a1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
          })
          res.write("data: [DONE]\n\n")
          res.end()
          return
        }

        sessionBCaptured.push(parsed)
        sessionBStep += 1
        const messages = (parsed["messages"] as Array<Record<string, unknown>>) ?? []
        const allContextText = messages
          .map((m) => (typeof m["content"] === "string" ? m["content"] : JSON.stringify(m["content"] ?? "")))
          .join("\n")
        const sMatch = /Persistent session file store(?:\s*\([^)]+\))?:\s*([^\n<]+)/.exec(allContextText)
        const pMatch = /Persistent personal file store(?:\s*\([^)]+\))?:\s*([^\n<]+)/.exec(allContextText)
        if (sMatch?.[1]) mountedSessionStore = sMatch[1].trim()
        if (pMatch?.[1]) mountedPersonalStore = pMatch[1].trim()

        if (sessionBStep === 1) {
          const notePath = path.join(mountedSessionStore, "ledger.md")
          const personalNotePath = path.join(mountedPersonalStore, "runbook.md")
          const overQuotaPath = path.join(mountedSessionStore, "too-big.txt")

          writeSse({
            id: "chatcmpl-b1",
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_write_sstore",
                      type: "function",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          path: notePath,
                          content: "# Investigation\nStep 1: baseline=12ms\n"
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "call_write_pstore",
                      type: "function",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          path: personalNotePath,
                          content: "# Personal Runbook\nAlways check FTS5 prefix indexes.\n"
                        })
                      }
                    },
                    {
                      index: 2,
                      id: "call_write_overquota",
                      type: "function",
                      function: {
                        name: "write",
                        arguments: JSON.stringify({
                          path: overQuotaPath,
                          content: "X".repeat(12_000)
                        })
                      }
                    },
                    {
                      index: 3,
                      id: "call_read_foreign_store",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ path: foreignStoreFile })
                      }
                    },
                    {
                      index: 4,
                      id: "call_search_local",
                      type: "function",
                      function: {
                        name: "call_dynamic_tool",
                        arguments: JSON.stringify({
                          namespace: "openagents",
                          toolName: "search_conversations",
                          arguments: { query: "MERKLE_SUBTREE_BEACON_9042", source: "local" }
                        })
                      }
                    },
                    {
                      index: 5,
                      id: "call_search_cloud",
                      type: "function",
                      function: {
                        name: "call_dynamic_tool",
                        arguments: JSON.stringify({
                          namespace: "openagents",
                          toolName: "search_conversations",
                          arguments: { query: "CONVEX_CLOUD_DECISION_7731", source: "cloud" }
                        })
                      }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          })
          writeSse({
            id: "chatcmpl-b1",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }]
          })
        } else if (sessionBStep === 2) {
          // Edit & grep the mounted session store + read the returned .jsonl transcript mirror!
          const searchToolMsg = String(
            messages.find((m) => m["role"] === "tool" && m["tool_call_id"] === "call_search_local")?.["content"] ?? ""
          )
          try {
            const parsedSearch = JSON.parse(searchToolMsg) as {
              results?: Array<{ transcriptPath?: string }>
            }
            discoveredTranscriptPath = parsedSearch.results?.[0]?.transcriptPath ?? ""
          } catch {
            const m = /"transcriptPath":\s*"([^"]+)"/.exec(searchToolMsg)
            discoveredTranscriptPath = m?.[1] ?? ""
          }
          const notePath = path.join(mountedSessionStore, "ledger.md")

          writeSse({
            id: "chatcmpl-b2",
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_edit_sstore",
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          path: notePath,
                          oldString: "baseline=12ms",
                          newString: "baseline=4.2ms"
                        })
                      }
                    },
                    {
                      index: 1,
                      id: "call_grep_pstore",
                      type: "function",
                      function: {
                        name: "grep",
                        arguments: JSON.stringify({
                          path: mountedPersonalStore,
                          pattern: "FTS5 prefix indexes"
                        })
                      }
                    },
                    {
                      index: 2,
                      id: "call_read_transcript",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ path: discoveredTranscriptPath })
                      }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          })
          writeSse({
            id: "chatcmpl-b2",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }]
          })
        } else {
          writeSse({
            id: "chatcmpl-b3",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "Verified stores and FTS5 search." }, finish_reason: null }]
          })
          writeSse({
            id: "chatcmpl-b3",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
          })
        }
        res.write("data: [DONE]\n\n")
        res.end()
      })
    })
    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()))

    const engine = new OpenAgentsEngine({
      cwd: wsDir,
      apiOrigin: `http://127.0.0.1:${(mockServer.address() as AddressInfo).port}`,
      databasePath: path.join(tmp, "opencode.db"),
      configDir: path.join(tmp, "cfg"),
      sessionsDir,
      storesDir,
      personalStoreScope: "pleb-user",
      storeQuotaBytes: 8_192, // 8 KiB quota to exercise live pre-flight quota rejection
      searchDbPath,
      projectsDir,
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_14256_test",
      harness: {
        gitSnapshot: false,
        faithCheck: false
      }
    })

    try {
      // 1. Run Conversation A -> automatically writes sanitized .jsonl mirror & indexes into FTS5
      engine.setConversation("conv-alpha-history")
      await engine.sendPrompt("Record our Merkle architecture beacon.", {
        conversationId: "conv-alpha-history"
      })
      await engine.waitForIdle("conv-alpha-history")

      const expectedTranscript = path.join(
        resolveProjectTranscriptsDir(wsDir, projectsDir),
        "conv-alpha-history.jsonl"
      )
      expect(fs.existsSync(expectedTranscript)).toBe(true)

      // 2. Sync a Convex cloud conversation into the same FTS5 database
      const cloudSync = engine.syncCloudConversationsToSearchIndex([
        {
          id: "conv-convex-cloud-1",
          workspaceRoot: "/remote/cloud/repo",
          title: "Cloud deployment architecture",
          branch: "main",
          body: "Agreed on CONVEX_CLOUD_DECISION_7731 for cross-device personal store sync."
        }
      ])
      expect(cloudSync.reindexedCount).toBe(1)

      // 3. Switch to Conversation B and exercise mounted stores + search_conversations + .jsonl read
      turnPhase = "sessionB"
      engine.setConversation("conv-beta-active")
      await engine.sendPrompt("Use mounted stores and search prior conversations.", {
        conversationId: "conv-beta-active"
      })
      await engine.waitForIdle("conv-beta-active")

      expect(sessionBCaptured.length).toBe(3)
      expect(mountedPersonalStore).toBe(resolvePersonalStoreFilesDir("pleb-user", storesDir))

      const diag = engine.getHarnessDiagnostics()
      expect(diag.conversationSearches).toBe(2)
      expect(diag.storeQuotaRejections).toBe(1)
      expect(diag.prefixInvalidations).toBe(0)

      const step2Msgs = (sessionBCaptured[1]?.["messages"] as Array<Record<string, unknown>>) ?? []
      const step3Msgs = (sessionBCaptured[2]?.["messages"] as Array<Record<string, unknown>>) ?? []
      const getRes = (msgs: Array<Record<string, unknown>>, id: string) =>
        String(msgs.find((m) => m["role"] === "tool" && m["tool_call_id"] === id)?.["content"] ?? "")

      expect(getRes(step2Msgs, "call_write_overquota")).toContain("exceeds store quota")
      expect(getRes(step2Msgs, "call_read_foreign_store")).not.toContain("FOREIGN_SESSION_STORE_PRIVATE")
      expect(getRes(step2Msgs, "call_search_local")).toContain("conv-alpha-history")
      expect(getRes(step2Msgs, "call_search_cloud")).toContain("conv-convex-cloud-1")

      expect(getRes(step3Msgs, "call_grep_pstore")).toContain("FTS5 prefix indexes")
      expect(fs.readFileSync(path.join(mountedSessionStore, "ledger.md"), "utf8")).toContain("baseline=4.2ms")
      expect(getRes(step3Msgs, "call_read_transcript")).toContain("MERKLE_SUBTREE_BEACON_9042")
    } finally {
      if (prevConfine === undefined) delete process.env["OA_AGENT_CONFINE_CWD"]
      else process.env["OA_AGENT_CONFINE_CWD"] = prevConfine
      await engine.close()
      await new Promise<void>((resolve) => mockServer.close(() => resolve()))
    }
  })
})
