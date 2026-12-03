import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildCompactBenchSummary,
  buildCompactLocalCodingSystemPrompt,
  buildHillclimbedCodingSystemPrompt,
  buildPostCompactWorkingSetSection,
  COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES,
  COMPACTION_SMALL_WINDOW_MAX_ANCHORS,
  createEmptyFaithCheckReceipts,
  createOaWorkerHarnessPlugin,
  DEFAULT_PSIONIC_MODEL_ID,
  defaultMaxSummaryCharsForWindow,
  evaluateFaithCheckReply,
  hashFileOnDisk,
  NEON_MODEL_IDENTITY,
  OpenAgentsEngine,
  PSIONIC_MODEL_IDENTITY,
  PSIONIC_OBS_MASK_COOLDOWN_TURNS,
  PSIONIC_OBS_MASK_KEEP_RECENT,
  PSIONIC_OBS_MASK_MIN_BYTES_32K,
  PSIONIC_OBS_MASK_PRESSURE_RATIO,
  PSIONIC_PROVIDER_ID,
  psionicObsMaskBreakEven,
  psionicObsMaskMinBytes,
  resolveHarnessModelIdentity,
  resolveToolSpillBudget,
  restoreBudgetForWindow,
  restoreItemCap,
  shouldDeferCompactionForCooldown,
  shouldTriggerPsionicObsMask,
  stabilizePsionicSessionDate,
  type OpenAgentsEngineEvent,
  type TrackedWorkspaceFile
} from "@openagentsinc/agent"

const cleanupDirs: Array<string> = []

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void
): Promise<{
  readonly server: http.Server
  readonly port: number
  readonly baseUrl: string
  readonly close: () => Promise<void>
}> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" })
      }
      res.end(err instanceof Error ? err.message : String(err))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as AddressInfo).port
  return {
    server,
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Array<Buffer> = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
}

function writeSseFrame(
  res: http.ServerResponse,
  id: string,
  model: string,
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: Record<string, unknown>
): void {
  res.write(
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {})
    })}\n\n`
  )
}

function extractSystemText(body: Record<string, unknown>): string {
  const msgs = Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : []
  return msgs
    .filter((m) => m["role"] === "system")
    .map((m) => (typeof m["content"] === "string" ? m["content"] : JSON.stringify(m["content"] ?? "")))
    .join("\n")
}

function extractToolNames(body: Record<string, unknown>): Array<string> {
  const tools = Array.isArray(body["tools"]) ? (body["tools"] as Array<Record<string, unknown>>) : []
  return tools
    .map((t) => {
      const fn = t["function"] as Record<string, unknown> | undefined
      return typeof fn?.["name"] === "string" ? fn["name"] : typeof t["name"] === "string" ? t["name"] : ""
    })
    .filter(Boolean)
}

describe("Phase 1c Psionic 32K local harness core algorithms (#14197)", () => {
  it("builds a byte-stable < 2.2 KB compact local system prompt with parameterized identity and SWA ordering", () => {
    const p1 = buildCompactLocalCodingSystemPrompt({ cwd: "/work/repo-alpha", platform: "macOS" })
    const p2 = buildCompactLocalCodingSystemPrompt({ cwd: "/work/repo-alpha", platform: "macOS" })

    expect(p1).toBe(p2) // 100% byte-stable across turns (zero volatile timestamps)
    expect(Buffer.byteLength(p1, "utf8")).toBeLessThan(COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES)
    expect(Buffer.byteLength(p1, "utf8")).toBeGreaterThan(500)
    expect(p1).toContain(PSIONIC_MODEL_IDENTITY)
    expect(p1).not.toContain(NEON_MODEL_IDENTITY)
    expect(p1.toLowerCase()).not.toContain("inky")
    expect(p1).toContain("read")
    expect(p1).toContain("edit")
    expect(p1).toContain("shell")
    expect(p1).toContain("Use `read`, `grep`, and `edit` tools instead of `shell` `sed`/`python3` scripts.")
    expect(p1).toContain("Do not inspect more than ~8–10 slices before starting edits")

    // Static rules precede Environment so cross-worktree KV prefixes match and Workspace stays in SWA recency window.
    const pb = buildCompactLocalCodingSystemPrompt({ cwd: "/work/repo-beta", platform: "macOS" })
    let sharedPrefix = 0
    const lim = Math.min(p1.length, pb.length)
    while (sharedPrefix < lim && p1[sharedPrefix] === pb[sharedPrefix]) sharedPrefix++
    expect(sharedPrefix).toBeGreaterThan(750)
    expect(p1.lastIndexOf("Environment:")).toBeGreaterThan(p1.indexOf("How to work:"))

    // Parameterized identity on both builders + helper
    expect(resolveHarnessModelIdentity("psionic")).toBe(PSIONIC_MODEL_IDENTITY)
    expect(resolveHarnessModelIdentity("openagents")).toBe(NEON_MODEL_IDENTITY)
    const neonPrompt = buildHillclimbedCodingSystemPrompt({ cwd: "/work/repo" })
    expect(neonPrompt).toContain(NEON_MODEL_IDENTITY)
    const customPrompt = buildHillclimbedCodingSystemPrompt({
      cwd: "/work/repo",
      modelIdentity: PSIONIC_MODEL_IDENTITY
    })
    expect(customPrompt).toContain(PSIONIC_MODEL_IDENTITY)
    expect(customPrompt).not.toContain(NEON_MODEL_IDENTITY)
  })

  it("omits multi-repo/git dumps at <= 16384 ctx and keeps 32K prompt strictly < 2200 UTF-8 bytes even with large sections", () => {
    const multiRepo = "# Workspace Repositories\n- repo-alpha/\n- repo-beta/\n- repo-gamma/\n"
    const gitSnap = [
      "# Workspace Git Snapshot (captured at session start)",
      "Branch: feat/psionic-harness",
      "Status:\n M src/app.ts\n?? notes.md",
      "Recent commits:\n1111111 commit one\n2222222 commit two\n3333333 commit three"
    ].join("\n")
    const hugePinned = `PINNED_KEY=ALPHA_99 ${"🚀".repeat(250)}`
    const hugeMemory = `# Active Verified Memory Facts\n- rule: ${"x".repeat(600)}`

    for (const smallCtx of [8_192, 16_384]) {
      const pSmall = buildCompactLocalCodingSystemPrompt({
        cwd: "/work/repo",
        platform: "macOS",
        contextTokens: smallCtx,
        multiRepoSection: multiRepo,
        gitSnapshotSection: gitSnap,
        pinnedContext: hugePinned,
        activeMemorySection: hugeMemory
      })
      expect(Buffer.byteLength(pSmall, "utf8")).toBeLessThan(1_400)
      expect(Buffer.byteLength(pSmall, "utf8")).toBeLessThan(COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES)
      expect(pSmall).not.toContain("repo-alpha")
      expect(pSmall).not.toContain("feat/psionic-harness")
      expect(pSmall).not.toContain("\uFFFD") // clean UTF-8 boundary truncation
      expect(pSmall).toContain("PINNED_KEY=ALPHA_99")
    }

    const p32k = buildCompactLocalCodingSystemPrompt({
      cwd: "/work/repo",
      platform: "macOS",
      contextTokens: 32_768,
      multiRepoSection: multiRepo,
      gitSnapshotSection: gitSnap,
      pinnedContext: "PINNED_RULE_32K",
      activeMemorySection: "- [project] port: 18794"
    })
    expect(Buffer.byteLength(p32k, "utf8")).toBeLessThan(COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES)
    expect(p32k).toContain("repo-alpha/")
    expect(p32k).toContain("Branch: feat/psionic-harness")
    expect(p32k).not.toContain("1111111 commit one") // recent commit dump stays omitted/bounded
  })

  it("scales tool spill caps, KV obs-mask pressure gate, and post-compact working-set restore safely for 8K/16K/32K", () => {
    // Dynamic spill budgets
    expect(resolveToolSpillBudget(PSIONIC_PROVIDER_ID, 32_768)).toEqual({
      thresholdChars: 8_000,
      thresholdLines: 350,
      targetChars: 6_000,
      targetLines: 240
    })
    expect(resolveToolSpillBudget(PSIONIC_PROVIDER_ID, 16_384)).toEqual({
      thresholdChars: 4_000,
      thresholdLines: 200,
      targetChars: 3_000,
      targetLines: 130
    })
    expect(resolveToolSpillBudget(PSIONIC_PROVIDER_ID, 8_192)).toEqual({
      thresholdChars: 2_500,
      thresholdLines: 120,
      targetChars: 1_800,
      targetLines: 80
    })
    expect(resolveToolSpillBudget("openagents", 200_000)).toEqual({
      thresholdChars: 40_000,
      thresholdLines: 1_800,
      targetChars: 36_000,
      targetLines: 1_500
    })

    // KV-cache-preserving 80% pressure gate (#14224)
    expect(PSIONIC_OBS_MASK_PRESSURE_RATIO).toBe(0.8)
    expect(PSIONIC_OBS_MASK_KEEP_RECENT).toBe(6)
    expect(PSIONIC_OBS_MASK_COOLDOWN_TURNS).toBe(10)
    expect(psionicObsMaskMinBytes(32_768)).toBe(PSIONIC_OBS_MASK_MIN_BYTES_32K)
    expect(psionicObsMaskMinBytes(32_768)).toBe(24_000)
    expect(shouldTriggerPsionicObsMask(26_214, 32_768)).toBe(false)
    expect(shouldTriggerPsionicObsMask(26_215, 32_768)).toBe(true)
    expect(shouldTriggerPsionicObsMask(13_107, 16_384)).toBe(false)
    expect(shouldTriggerPsionicObsMask(13_108, 16_384)).toBe(true)
    expect(shouldTriggerPsionicObsMask(6_553, 8_192)).toBe(false)
    expect(shouldTriggerPsionicObsMask(6_554, 8_192)).toBe(true)

    // Local prefill break-even gate: reject wiping 88 KB (~22K tok) prefix for an 8 KB mask, allow 24 KB / 64 KB
    expect(psionicObsMaskBreakEven(8_000, 88_000)).toBe(false)
    expect(psionicObsMaskBreakEven(24_000, 64_000)).toBe(true)
    expect(psionicObsMaskBreakEven(0, 10_000)).toBe(false)

    // Frozen session core/date prevents midnight KV prefix invalidations (#14224)
    const sysParts = [{ type: "text", text: "Rules\nToday's date: Tue Dec 01 2026\nEnd" }]
    const dateMsgs: Array<Record<string, unknown>> = [
      { role: "user", content: "hi" },
      { role: "system", content: "Today's date is now: Tue Dec 01 2026" },
      {
        role: "system",
        content: [
          { type: "text", text: "Today's date is now: Wed Dec 02 2026\nKeep this notice." }
        ]
      }
    ]
    const stabilized = stabilizePsionicSessionDate(sysParts, dateMsgs, "Mon Nov 30 2026")
    expect(stabilized).toBe(3)
    expect(sysParts[0]!.text).toContain("Today's date: Mon Nov 30 2026")
    expect(dateMsgs.length).toBe(2) // standalone midnight delta message stripped completely
    expect(JSON.stringify(dateMsgs)).not.toContain("Today's date is now:")
    expect(JSON.stringify(dateMsgs)).toContain("Keep this notice.")

    // Restore budget & item cap stay <= 25% of context window across 8K / 16K / 32K
    for (const [ctxWin, expectedBudget, expectedItemCap] of [
      [8_192, 2_048, 409],
      [16_384, 4_096, 819],
      [32_768, 8_192, 1_638]
    ] as const) {
      const budget = restoreBudgetForWindow(ctxWin, false)
      const cap = restoreItemCap(budget, 5, 5000)
      expect(budget).toBe(expectedBudget)
      expect(budget).toBeLessThanOrEqual(Math.floor(ctxWin * 0.25))
      expect(cap).toBe(expectedItemCap)
      expect(cap * 5).toBeLessThanOrEqual(budget)
    }

    // Verify real working-set restore & Compact-Bench summary stay safely bounded on disk at 8K/16K/32K
    const ws = makeTempDir("oa-psionic-restore-")
    const tracked: Array<TrackedWorkspaceFile> = []
    for (let i = 0; i < 6; i++) {
      const name = `mod_${i}.ts`
      const abs = path.join(ws, name)
      fs.writeFileSync(abs, `export const MOD_${i} = "${"abcdefghij".repeat(600)}"\n`, "utf8")
      const disk = hashFileOnDisk(abs)
      tracked.push({
        relPath: name,
        absPath: abs,
        edited: i < 3,
        editCount: i < 3 ? 1 : 0,
        recencySeq: i + 1,
        existsAtLastTouch: disk.exists,
        diskHash: disk.hash
      })
    }

    const summaryLens: Record<number, number> = {}
    for (const ctxWin of [8_192, 16_384, 32_768]) {
      const restored = buildPostCompactWorkingSetSection({
        cwd: ws,
        trackedFiles: tracked,
        contextWindowTokens: ctxWin,
        gitPorcelainOverride: " M mod_0.ts\n M mod_1.ts\n"
      })
      expect(restored.restoredFiles).toBeGreaterThanOrEqual(1)
      // Estimated tokens of restored working set must never exceed ~28% of window (including markdown headers)
      expect(Math.ceil(restored.section.length / 3)).toBeLessThanOrEqual(Math.ceil(ctxWin * 0.28))

      const compacted = buildCompactBenchSummary({
        messages: [
          { role: "user", text: "Fix QUOTA_LIMIT_V7=9942 in mod_0.ts for ticket OA-14197" },
          { role: "tool", text: "", toolResults: [{ name: "shell", text: `${"log line\n".repeat(80)}DIAG_ERR=FAIL_5512\n`, isError: true }] }
        ],
        cwd: ws,
        trackedFiles: tracked,
        trackedCmds: [],
        editEpoch: 1,
        includeMemTrace: true,
        includeWorkingSet: true,
        contextWindowTokens: ctxWin
      })
      summaryLens[ctxWin] = compacted.summary.length
      expect(compacted.summary).toContain("OA-14197")
      expect(compacted.summary).toContain("QUOTA_LIMIT_V7=9942")
      expect(compacted.summary).toContain("DIAG_ERR=FAIL_5512")
      expect(compacted.summary).toContain("[MemTrace Live State-Consistency Report")
      expect(compacted.summary).toContain("# Restored Working Set (Post-Compaction)")
    }
    expect(summaryLens[8_192]!).toBeLessThan(summaryLens[16_384]!)
    expect(summaryLens[16_384]!).toBeLessThan(summaryLens[32_768]!)
    expect(summaryLens[8_192]!).toBeLessThanOrEqual(2_400)
    expect(summaryLens[16_384]!).toBeLessThanOrEqual(4_500)
    expect(summaryLens[32_768]!).toBeLessThanOrEqual(6_000)
  })

  it("enforces unified 32K compaction budget, filters pre-existing dirty git files, caps anchors <= 20, and checks cooldown (#14223)", () => {
    expect(defaultMaxSummaryCharsForWindow(8_192)).toBe(2_400)
    expect(defaultMaxSummaryCharsForWindow(16_384)).toBe(4_500)
    expect(defaultMaxSummaryCharsForWindow(32_768)).toBe(6_000)
    expect(defaultMaxSummaryCharsForWindow(65_536)).toBe(16_000)

    const ws = makeTempDir("oa-dirty-filter-ws-")
    fs.mkdirSync(path.join(ws, "apps/desktop/linux"), { recursive: true })
    fs.mkdirSync(path.join(ws, "apps/desktop/windows"), { recursive: true })
    fs.writeFileSync(path.join(ws, "apps/desktop/linux/main.c"), `// linux ${"x".repeat(4000)}\n`, "utf8")
    fs.writeFileSync(path.join(ws, "apps/desktop/windows/main.c"), `// windows ${"y".repeat(4000)}\n`, "utf8")
    const sessionEdited = path.join(ws, "OpenAgentsApp.ts")
    const newlyDirtied = path.join(ws, "AppFooter.ts")
    fs.writeFileSync(sessionEdited, `export const renderFooter = () => "tok/s"\n`, "utf8")
    fs.writeFileSync(newlyDirtied, `export const formatTokPerSec = (n: number) => \`\${n} tok/s\`\n`, "utf8")
    const disk = hashFileOnDisk(sessionEdited)
    const tracked: Array<TrackedWorkspaceFile> = [
      {
        relPath: "OpenAgentsApp.ts",
        absPath: sessionEdited,
        edited: true,
        editCount: 1,
        recencySeq: 2,
        existsAtLastTouch: disk.exists,
        diskHash: disk.hash
      }
    ]
    const porcelain = [
      " M apps/desktop/linux/main.c",
      " M apps/desktop/windows/main.c",
      " M OpenAgentsApp.ts",
      " M AppFooter.ts"
    ].join("\n")
    const initialDirty = new Set(["apps/desktop/linux/main.c", "apps/desktop/windows/main.c"])

    // Build 35 distinct high-value anchors + pre-existing dirty paths in history
    const manyAnchors = Array.from({ length: 35 }, (_, i) => `ANCHOR_KEY_${i + 100}=VAL_${i + 200}`).join(" ")
    const built = buildCompactBenchSummary({
      messages: [
        { role: "user", text: "Render model name and tok/s footer in OpenAgentsApp.ts" },
        {
          role: "tool",
          text: "",
          toolResults: [
            {
              name: "shell",
              text: `apps/desktop/linux/main.c apps/desktop/windows/main.c ${manyAnchors} ${"pad ".repeat(1500)}`,
              isError: false
            }
          ]
        }
      ],
      cwd: ws,
      trackedFiles: tracked,
      trackedCmds: [],
      editEpoch: 1,
      includeMemTrace: true,
      includeWorkingSet: true,
      contextWindowTokens: 32_768,
      initialDirtyPaths: initialDirty,
      gitPorcelainOverride: porcelain
    })

    // Unified 32K total cap <= 6,000 chars
    expect(built.summary.length).toBeLessThanOrEqual(6_000)

    // Pre-existing unrelated dirty files MUST NOT pollute Identifiers or Working Set
    const idLine = built.summary.split("\n").find((l) => l.startsWith("[Preserved Exact Identifiers & Paths]: "))
    expect(idLine).toBeTruthy()
    expect(idLine!).not.toContain("apps/desktop/linux/main.c")
    expect(idLine!).not.toContain("apps/desktop/windows/main.c")
    const wsIdx = built.summary.indexOf("# Restored Working Set (Post-Compaction)")
    expect(wsIdx).toBeGreaterThan(0)
    const wsSection = built.summary.slice(wsIdx)
    expect(wsSection).not.toContain("apps/desktop/linux/main.c")
    expect(wsSection).not.toContain("apps/desktop/windows/main.c")
    // Session-edited and newly dirtied files MUST be restored
    expect(wsSection).toContain("OpenAgentsApp.ts")
    expect(wsSection).toContain("AppFooter.ts")

    // Identifier cap <= 20 on <= 32K windows
    const anchorItems = idLine!.replace("[Preserved Exact Identifiers & Paths]: ", "").split(", ").filter(Boolean)
    expect(anchorItems.length).toBeLessThanOrEqual(COMPACTION_SMALL_WINDOW_MAX_ANCHORS)

    // 3-turn compaction cooldown unless > 92% context or manual
    expect(
      shouldDeferCompactionForCooldown({
        turnsSinceLastCompaction: 1,
        estimatedPromptTokens: 27_800,
        contextWindowTokens: 32_768
      })
    ).toBe(true)
    expect(
      shouldDeferCompactionForCooldown({
        turnsSinceLastCompaction: 1,
        estimatedPromptTokens: 30_500, // 93.1% > 92% emergency threshold
        contextWindowTokens: 32_768
      })
    ).toBe(false)
    expect(
      shouldDeferCompactionForCooldown({
        turnsSinceLastCompaction: 3,
        estimatedPromptTokens: 27_800,
        contextWindowTokens: 32_768
      })
    ).toBe(false)
    expect(
      shouldDeferCompactionForCooldown({
        turnsSinceLastCompaction: 1,
        estimatedPromptTokens: 27_800,
        contextWindowTokens: 32_768,
        isManual: true
      })
    ).toBe(false)
  })

  it("never triggers false-positive FaithCheck retries on plain conversational Inkling replies", () => {
    const empty = createEmptyFaithCheckReceipts()
    const conversationalReplies = [
      "Hello! How can I help you with your codebase today?",
      "2 + 2 = 4.",
      "To test a Python module, run `pytest` and check if all tests pass.",
      "Make sure all tests pass before opening a pull request.",
      "Keep running the suite until all tests pass, then inspect `git status`.",
      "You can use `git commit` when you are ready; I have not committed anything."
    ]
    for (const reply of conversationalReplies) {
      expect(evaluateFaithCheckReply(reply, empty)).toBeNull()
    }
    // Actual ungrounded claim still caught
    expect(evaluateFaithCheckReply("Done! All tests pass now.", { ...empty, hasEdited: true })).toContain(
      "no shell test/verification command"
    )
  })
})

describe("Phase 1c Psionic live @opencode/sdk/effect harness integration (#14197)", () => {
  it("supports mid-thread Neon <-> Psionic switching with compact < 2.2 KB prompt, dynamic spill caps (8K/4K/2.5K), and Compact-Bench + MemTrace", async () => {
    const ws = makeTempDir("oa-psionic-switch-harness-ws-")
    const cfgDir = makeTempDir("oa-psionic-switch-harness-cfg-")

    // Seed sibling child git repo + big file to verify multi-repo omission at <=16K & dynamic spill caps
    fs.mkdirSync(path.join(ws, "child-repo-a", ".git"), { recursive: true })
    fs.writeFileSync(
      path.join(ws, "big.txt"),
      `${"LINE 0123456789abcdef\n".repeat(450)}TAIL_MARKER_8899\n`,
      "utf8"
    )
    fs.writeFileSync(path.join(ws, "app.py"), "VALUE = 1\n", "utf8")

    const neonRequests: Array<Record<string, unknown>> = []
    const psionicRequests: Array<Record<string, unknown>> = []
    let activeCtxLimit = 16_384
    let psionicStep = 0

    const neonServer = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        // Ignore background session-title generation requests
        writeSseFrame(res, "neon-title", "google/gemini-4-neon", {
          role: "assistant",
          content: "Mock Title"
        })
        writeSseFrame(res, "neon-title", "google/gemini-4-neon", {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      neonRequests.push(body)
      writeSseFrame(res, "neon-1", "google/gemini-4-neon", {
        role: "assistant",
        content: "Cloud Neon reply."
      })
      writeSseFrame(res, "neon-1", "google/gemini-4-neon", {}, "stop")
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const psionicServer = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        // Ignore background session-title generation requests
        writeSseFrame(res, "ps-title", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Mock Title"
        })
        writeSseFrame(res, "ps-title", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      psionicRequests.push(body)
      psionicStep += 1
      const measuredPromptTokens = Math.ceil(JSON.stringify(body).length / 4)
      const usage = {
        prompt_tokens: measuredPromptTokens,
        completion_tokens: 24,
        total_tokens: measuredPromptTokens + 24
      }

      if (psionicStep === 1) {
        // Call read on big.txt (> 9KB) at 16K ctx -> MUST spill to <= 3,000 chars!
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_read_16k",
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: "big.txt" }) }
            }
          ]
        })
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", usage)
      } else if (psionicStep === 2) {
        // Edit app.py for MemTrace compaction check
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_edit_app",
              type: "function",
              function: {
                name: "edit",
                arguments: JSON.stringify({
                  path: "app.py",
                  oldString: "VALUE = 1",
                  newString: "VALUE = 2"
                })
              }
            }
          ]
        })
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", usage)
      } else if (psionicStep === 3) {
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Read big.txt and updated app.py."
        })
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {}, "stop", usage)
      } else if (psionicStep === 4) {
        // Turn at 8K ctx: call shell emitting 5,000 chars -> MUST spill to <= 1,800 chars!
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_shell_8k",
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command: "node -e 'console.log(\"X\".repeat(5000) + \"\\nEND_TOKEN_8K\")'"
                })
              }
            }
          ]
        })
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", usage)
      } else {
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Verified 8K and post-compaction state."
        })
        writeSseFrame(res, `ps-${psionicStep}`, DEFAULT_PSIONIC_MODEL_ID, {}, "stop", usage)
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${neonServer.port}`,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: true,
      initialAuthHeader: "Bearer oa_at_psionic_harness",
      psionic: {
        ensureServerBaseUrl: async () => psionicServer.baseUrl,
        getContextLimit: () => activeCtxLimit
      },
      harness: {
        gitSnapshot: false
      }
    })

    try {
      const convId = "conv-mid-thread-switch"
      engine.setConversation(convId)

      // 1. Start thread on Neon (cloud)
      await engine.sendPrompt("Hello from cloud Neon", {
        conversationId: convId,
        model: "google/gemini-4-neon"
      })
      await engine.waitForIdle(convId)

      const neonSys1 = extractSystemText(neonRequests[0]!)
      expect(neonSys1).toContain(NEON_MODEL_IDENTITY)
      expect(neonSys1).toContain("child-repo-a/")
      expect(extractToolNames(neonRequests[0]!)).toContain("get_dynamic_tools")
      expect(extractToolNames(neonRequests[0]!)).toContain("call_dynamic_tool")

      // 2. Switch mid-thread to Psionic @ 16K ctx
      await engine.sendPrompt("Inspect big.txt and update app.py for ticket OA-14197.", {
        conversationId: convId,
        model: "psionic/inkling-2-mini"
      })
      await engine.waitForIdle(convId)

      const psSys1 = extractSystemText(psionicRequests[0]!)
      const psSys2 = extractSystemText(psionicRequests[1]!)
      expect(psSys1).toBe(psSys2) // byte-stable across tool steps!
      expect(Buffer.byteLength(psSys1, "utf8")).toBeLessThan(COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES)
      expect(psSys1).toContain(PSIONIC_MODEL_IDENTITY)
      expect(psSys1).not.toContain(NEON_MODEL_IDENTITY)
      expect(psSys1).not.toContain("child-repo-a/") // omitted at 16K!
      const psTools16k = extractToolNames(psionicRequests[0]!)
      expect(psTools16k).toContain("read")
      expect(psTools16k).toContain("edit")
      expect(psTools16k).toContain("shell")
      expect(psTools16k).not.toContain("execute")
      expect(psTools16k).not.toContain("subagent")
      expect(psTools16k).not.toContain("skill")

      // Verify 16K spill cap bounded big.txt read to <= 3,000 chars while preserving tail!
      const step2Messages = psionicRequests[1]!["messages"] as Array<Record<string, unknown>>
      const readToolMsg = step2Messages.find((m) => m["role"] === "tool")
      const readContent = typeof readToolMsg?.["content"] === "string" ? readToolMsg["content"] : ""
      expect(readContent.length).toBeLessThanOrEqual(3_100)
      expect(readContent).toContain("trimmed tool output")
      expect(readContent).toContain("TAIL_MARKER_8899")

      // 3. Lower context limit dynamically to 8,192 and verify 2,500/1,800 spill cap!
      activeCtxLimit = 8_192
      await engine.sendPrompt("Run large shell command at 8K context.", {
        conversationId: convId,
        model: "psionic/inkling-2-mini"
      })
      await engine.waitForIdle(convId)

      const step5Messages = psionicRequests[4]!["messages"] as Array<Record<string, unknown>>
      const shellToolMsg = [...step5Messages].reverse().find((m) => m["role"] === "tool")
      const shellContent = typeof shellToolMsg?.["content"] === "string" ? shellToolMsg["content"] : ""
      expect(shellContent.length).toBeLessThanOrEqual(1_900)
      expect(shellContent).toContain("trimmed tool output")
      expect(shellContent).toContain("END_TOKEN_8K")

      // 4. Induce external file drift on app.py and compact while on Psionic (8K)
      fs.writeFileSync(path.join(ws, "app.py"), "VALUE = 999\n", "utf8")
      const compactRes = await engine.compactSession()
      expect(compactRes.ok).toBe(true)
      await engine.waitForIdle(convId)

      await engine.sendPrompt("Check post-compact memory.", {
        conversationId: convId,
        model: "psionic/inkling-2-mini"
      })
      await engine.waitForIdle(convId)

      const postCompactStr = JSON.stringify(psionicRequests[psionicRequests.length - 1])
      expect(postCompactStr).toContain("OA-14197")
      expect(postCompactStr).toContain("FILE STALE / MODIFIED ON DISK")
      expect(postCompactStr).toContain("Restored Working Set (Post-Compaction)")
      const diag = engine.getHarnessDiagnostics()
      expect(diag.compactions).toBe(1)
      expect(diag.memTraceDrifts).toBeGreaterThanOrEqual(1)
      expect(diag.workingSetRestores).toBeGreaterThanOrEqual(1)

      // 5. Switch mid-thread BACK to cloud Neon and verify Neon profile restores cleanly
      await engine.sendPrompt("Back on Neon now", {
        conversationId: convId,
        model: "google/gemini-4-neon"
      })
      await engine.waitForIdle(convId)

      const neonSys2 = extractSystemText(neonRequests[1]!)
      expect(neonSys2).toContain(NEON_MODEL_IDENTITY)
      expect(neonSys2).toContain("child-repo-a/")
      expect(extractToolNames(neonRequests[1]!)).toContain("get_dynamic_tools")
      expect(extractToolNames(neonRequests[1]!)).toContain("call_dynamic_tool")
    } finally {
      await engine.close()
      await neonServer.close()
      await psionicServer.close()
    }
  }, 30_000)

  it("keeps Psionic message prefix strictly append-only below 80% ctx, preserves keepM=6 recent tools, and enforces cooldown (#14224)", async () => {
    const ws = makeTempDir("oa-psionic-kv-ws-")
    const cfgDir1 = makeTempDir("oa-psionic-kv-cfg1-")
    const cfgDir2 = makeTempDir("oa-psionic-kv-cfg2-")

    // Create 12 files (~2.35 KB each, just under the 2,500-char 8K spill cap) with distinct anchor tokens
    for (let i = 1; i <= 12; i++) {
      fs.writeFileSync(
        path.join(ws, `chunk_${i}.txt`),
        `${`CHUNK_${i}_DATA_0123456789abcdef\n`.repeat(74)}ANCHOR_TOKEN_C${i}=VAL_${i}001\n`,
        "utf8"
      )
    }

    // Part A: 32K ctx with 5 tool calls (~12 KB total << 65% of 32K = 21.3K tokens).
    // Even with obsMaskCacheCPct: 100, Psionic MUST stay strictly append-only (0 obsMasks)!
    const bodies32k: Array<Record<string, unknown>> = []
    let step32k = 0
    const mock32k = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        writeSseFrame(res, "kv32-title", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "Title" })
        writeSseFrame(res, "kv32-title", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      bodies32k.push(body)
      step32k += 1
      if (step32k <= 5) {
        writeSseFrame(res, `kv32-${step32k}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_32k_${step32k}`,
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: `chunk_${step32k}.txt` }) }
            }
          ]
        })
        writeSseFrame(res, `kv32-${step32k}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls")
      } else {
        writeSseFrame(res, `kv32-${step32k}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Read all 5 chunks without prefix invalidation."
        })
        writeSseFrame(res, `kv32-${step32k}`, DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine32k = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgDir1,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock32k.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: {
        gitSnapshot: false,
        obsMaskCacheCPct: 100
      }
    })

    try {
      await engine32k.sendPrompt("Read chunks 1 through 5.", { model: "psionic/inkling-2-mini" })
      await engine32k.waitForIdle()

      expect(bodies32k.length).toBe(6)
      expect(engine32k.getHarnessDiagnostics().obsMasks).toBe(0)
      // Verify strict append-only prefix across every step in the trajectory!
      for (let i = 1; i < bodies32k.length; i++) {
        const prevMsgs = bodies32k[i - 1]!["messages"] as Array<unknown>
        const currMsgs = bodies32k[i]!["messages"] as Array<unknown>
        expect(currMsgs.length).toBeGreaterThan(prevMsgs.length)
        expect(JSON.stringify(currMsgs.slice(0, prevMsgs.length))).toBe(JSON.stringify(prevMsgs))
      }
      expect(JSON.stringify(bodies32k[bodies32k.length - 1])).not.toContain("[Observation masked:")
    } finally {
      await engine32k.close()
      await mock32k.close()
    }

    // Part B: 32K ctx (80% threshold = 26,214 tokens ~= 104.8 KB) with 14 tool calls (~7.6 KB each,
    // just under the 8,000-char 32K spill cap). Early steps stay strictly append-only; once > 80% ctx
    // with >= 24 KB maskable and >= 25% local break-even reclaim, a single epoch mask fires while
    // preserving anchors & the last 6 tool turns (keepM = 6), and subsequent turns honor the 10-turn
    // cooldown with byte-identical sticky prefixes!
    for (let i = 1; i <= 16; i++) {
      fs.writeFileSync(
        path.join(ws, `chunk32_${i}.txt`),
        `${`CHUNK32_${i}_DATA_0123456789abcdef0123456789abcdef\n`.repeat(145)}ANCHOR_TOKEN_C${i}=VAL_${i}001\n`,
        "utf8"
      )
    }

    const bodies32kPressure: Array<Record<string, unknown>> = []
    let step32p = 0
    const mock32p = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        writeSseFrame(res, "kv32p-title", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "Title" })
        writeSseFrame(res, "kv32p-title", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      bodies32kPressure.push(body)
      step32p += 1
      // Mirror real psionic-inkling-serve usage reporting based on actual trimmed request size
      const measuredPromptTokens = Math.ceil(JSON.stringify(body).length / 4)
      const usage = {
        prompt_tokens: measuredPromptTokens,
        completion_tokens: 24,
        total_tokens: measuredPromptTokens + 24
      }
      if (step32p <= 15) {
        writeSseFrame(res, `kv32p-${step32p}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_32p_${step32p}`,
              type: "function",
              function: {
                name: "shell",
                arguments: JSON.stringify({
                  command: `cat chunk32_${step32p}.txt`
                })
              }
            }
          ]
        })
        writeSseFrame(res, `kv32p-${step32p}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", usage)
      } else {
        writeSseFrame(res, `kv32p-${step32p}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Finished reading under 32K pressure."
        })
        writeSseFrame(res, `kv32p-${step32p}`, DEFAULT_PSIONIC_MODEL_ID, {}, "stop", usage)
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine32p = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgDir2,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock32p.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: {
        gitSnapshot: false
      }
    })

    try {
      await engine32p.sendPrompt("Inspect chunks repeatedly under 32K context.", {
        model: "psionic/inkling-2-mini"
      })
      await engine32p.waitForIdle()

      expect(engine32p.getHarnessDiagnostics().obsMasks).toBeGreaterThanOrEqual(1)
      // Early steps below 80% of 32K remained strictly unmasked and append-only!
      expect(JSON.stringify(bodies32kPressure[1])).not.toContain("[Observation masked:")
      expect(JSON.stringify(bodies32kPressure[5])).not.toContain("[Observation masked:")
      expect(JSON.stringify(bodies32kPressure[8])).not.toContain("[Observation masked:")

      // Final step contains masked stubs preserving high-value anchor tokens, while keeping last 6 tool outputs unmasked (#14224)!
      const finalMsgs = bodies32kPressure[bodies32kPressure.length - 1]!["messages"] as Array<
        Record<string, unknown>
      >
      const toolMsgs = finalMsgs.filter((m) => m["role"] === "tool")
      expect(toolMsgs.length).toBe(15)
      const maskedToolMsgs = toolMsgs.filter((m) => String(m["content"]).includes("[Observation masked:"))
      expect(maskedToolMsgs.length).toBeGreaterThanOrEqual(5)
      expect(String(toolMsgs[0]!["content"])).toContain("ANCHOR_TOKEN_C1=VAL_1001")
      // Last 6 tool results stay intact for multi-file editing working set (keepM = 6)
      for (let tail = 1; tail <= 6; tail++) {
        expect(String(toolMsgs[toolMsgs.length - tail]!["content"])).not.toContain("[Observation masked:")
      }

      // Verify sticky prefix stability & 10-turn cooldown AFTER the epoch mask fired (subsequent steps never re-wipe!)
      const firstMaskedBodyIdx = bodies32kPressure.findIndex((b) =>
        JSON.stringify(b).includes("[Observation masked:")
      )
      expect(firstMaskedBodyIdx).toBeGreaterThan(8)
      for (let j = firstMaskedBodyIdx + 1; j < bodies32kPressure.length; j++) {
        const prev = bodies32kPressure[j - 1]!["messages"] as Array<unknown>
        const next = bodies32kPressure[j]!["messages"] as Array<unknown>
        expect(JSON.stringify(next.slice(0, prev.length))).toBe(JSON.stringify(prev))
      }
    } finally {
      await engine32p.close()
      await mock32p.close()
    }
  }, 30_000)

  it("runs bounded FaithCheck on local Psionic coding turns without triggering on plain conversational turns", async () => {
    const ws = makeTempDir("oa-psionic-faith-ws-")
    const cfgDir = makeTempDir("oa-psionic-faith-cfg-")
    fs.writeFileSync(path.join(ws, "calc.py"), "def add(a, b): return a + b\n", "utf8")

    let calls = 0
    const mock = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        writeSseFrame(res, "fc-title", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "Title" })
        writeSseFrame(res, "fc-title", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      calls += 1
      if (calls === 1) {
        // Turn 1: Plain conversational question — must NOT trigger FaithCheck retry!
        writeSseFrame(res, "fc-1", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Hi! To verify Python code, run pytest and make sure all tests pass."
        })
        writeSseFrame(res, "fc-1", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      } else if (calls === 2) {
        // Turn 2 step 1: Edit calc.py
        writeSseFrame(res, "fc-2", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_edit_calc",
              type: "function",
              function: {
                name: "edit",
                arguments: JSON.stringify({
                  path: "calc.py",
                  oldString: "return a + b",
                  newString: "return a + b + 0"
                })
              }
            }
          ]
        })
        writeSseFrame(res, "fc-2", DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls")
      } else if (calls === 3) {
        // Turn 2 step 2: False claim without running shell tests -> triggers 1 bounded FaithCheck retry!
        writeSseFrame(res, "fc-3", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Updated calc.py and all tests pass!"
        })
        writeSseFrame(res, "fc-3", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      } else {
        // Turn 2 step 3 (after FaithCheck nudge): Even if it still claims pass, faithRetries < 1 caps retries at 1!
        writeSseFrame(res, "fc-4", DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "All tests pass (bounded retry cap check)."
        })
        writeSseFrame(res, "fc-4", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const events: Array<OpenAgentsEngineEvent> = []
    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: { gitSnapshot: false },
      onEvent: (ev) => events.push(ev)
    })

    try {
      // 1. Plain conversational turn: zero FaithCheck retries
      await engine.sendPrompt("How do I run tests in Python?", { model: "psionic/inkling-2-mini" })
      await engine.waitForIdle()
      expect(calls).toBe(1)
      expect(engine.getHarnessDiagnostics().faithCheckRetries).toBe(0)

      // 2. Local coding turn with ungrounded pass claim: exactly 1 bounded retry (never infinite loop)
      await engine.sendPrompt("Update calc.py.", { model: "psionic/inkling-2-mini" })
      await engine.waitForIdle()
      expect(calls).toBe(4)
      expect(engine.getHarnessDiagnostics().faithCheckRetries).toBe(1)
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)

  it("honors providerIDs multi-provider and backward-compat providerID scoping at runtime", async () => {
    const ws = makeTempDir("oa-psionic-scope-ws-")
    const cfg1 = makeTempDir("oa-psionic-scope-cfg1-")
    const cfg2 = makeTempDir("oa-psionic-scope-cfg2-")

    const psionicBodies1: Array<Record<string, unknown>> = []
    const mock1 = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length > 0) psionicBodies1.push(body)
      writeSseFrame(res, "sc-1", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "ok" })
      writeSseFrame(res, "sc-1", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      res.write("data: [DONE]\n\n")
      res.end()
    })

    // Backward-compat `providerID: "openagents"` MUST skip `psionic` context hook!
    const engineOnlyNeon = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfg1,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock1.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: { enabled: false },
      extraPlugins: [
        createOaWorkerHarnessPlugin({
          getCwd: () => ws,
          providerID: "openagents",
          config: { gitSnapshot: false }
        })
      ]
    })

    try {
      await engineOnlyNeon.sendPrompt("hello", { model: "psionic/inkling-2-mini" })
      await engineOnlyNeon.waitForIdle()
      const sys = extractSystemText(psionicBodies1[0]!)
      expect(sys).not.toContain(PSIONIC_MODEL_IDENTITY)
    } finally {
      await engineOnlyNeon.close()
      await mock1.close()
    }

    // Explicit `providerIDs: ["psionic"]` applies compact local prompt to `psionic`!
    const psionicBodies2: Array<Record<string, unknown>> = []
    const mock2 = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length > 0) psionicBodies2.push(body)
      writeSseFrame(res, "sc-2", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "ok" })
      writeSseFrame(res, "sc-2", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engineOnlyPsionic = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfg2,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock2.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: { enabled: false },
      extraPlugins: [
        createOaWorkerHarnessPlugin({
          getCwd: () => ws,
          providerIDs: [PSIONIC_PROVIDER_ID],
          config: { gitSnapshot: false }
        })
      ]
    })

    try {
      await engineOnlyPsionic.sendPrompt("hello", { model: "psionic/inkling-2-mini" })
      await engineOnlyPsionic.waitForIdle()
      const sys = extractSystemText(psionicBodies2[0]!)
      expect(sys).toContain(PSIONIC_MODEL_IDENTITY)
      expect(Buffer.byteLength(sys, "utf8")).toBeLessThan(COMPACT_LOCAL_SYSTEM_PROMPT_MAX_BYTES)
    } finally {
      await engineOnlyPsionic.close()
      await mock2.close()
    }

    // `providerIDs: null` accepted cleanly for all-provider mode
    expect(
      createOaWorkerHarnessPlugin({
        getCwd: () => ws,
        providerIDs: null
      }).id
    ).toBe("openagents.worker.harness")
  }, 30_000)

  it("lands <= 12K tokens after 32K psionic compaction instead of double-compacting at 27K (#14223)", async () => {
    const ws = makeTempDir("oa-psionic-compact-headroom-ws-")
    const cfgDir = makeTempDir("oa-psionic-compact-headroom-cfg-")
    for (let i = 1; i <= 6; i++) {
      fs.writeFileSync(
        path.join(ws, `file_${i}.ts`),
        `export const FILE_${i} = "${`line_${i}_0123456789abcdef\n`.repeat(240)}"\n`,
        "utf8"
      )
    }

    const bodies: Array<Record<string, unknown>> = []
    let step = 0
    const mock = await startMockServer(async (req, res) => {
      const body = await readJsonBody(req)
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      if (tools.length === 0) {
        writeSseFrame(res, "ch-title", DEFAULT_PSIONIC_MODEL_ID, { role: "assistant", content: "Title" })
        writeSseFrame(res, "ch-title", DEFAULT_PSIONIC_MODEL_ID, {}, "stop")
        res.write("data: [DONE]\n\n")
        res.end()
        return
      }
      bodies.push(body)
      step += 1
      const measuredPromptTokens = Math.ceil(JSON.stringify(body).length / 4)
      const usage = {
        prompt_tokens: measuredPromptTokens,
        completion_tokens: 32,
        total_tokens: measuredPromptTokens + 32
      }
      if (step <= 6) {
        writeSseFrame(res, `ch-${step}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call_ch_${step}`,
              type: "function",
              function: { name: "read", arguments: JSON.stringify({ path: `file_${step}.ts` }) }
            }
          ]
        })
        writeSseFrame(res, `ch-${step}`, DEFAULT_PSIONIC_MODEL_ID, {}, "tool_calls", usage)
      } else {
        writeSseFrame(res, `ch-${step}`, DEFAULT_PSIONIC_MODEL_ID, {
          role: "assistant",
          content: "Finished inspecting files."
        })
        writeSseFrame(res, `ch-${step}`, DEFAULT_PSIONIC_MODEL_ID, {}, "stop", usage)
      }
      res.write("data: [DONE]\n\n")
      res.end()
    })

    const engine = new OpenAgentsEngine({
      cwd: ws,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      psionic: {
        ensureServerBaseUrl: async () => mock.baseUrl,
        getContextLimit: () => 32_768
      },
      harness: { gitSnapshot: false }
    })

    try {
      await engine.sendPrompt("Inspect file_1.ts through file_6.ts and summarize.", {
        model: "psionic/inkling-2-mini"
      })
      await engine.waitForIdle()

      const preCompactTokens = Math.ceil(JSON.stringify(bodies[bodies.length - 1]).length / 4)
      expect(preCompactTokens).toBeGreaterThan(8_000)

      const compactRes = await engine.compactSession()
      expect(compactRes.ok).toBe(true)
      await engine.waitForIdle()

      await engine.sendPrompt("Now apply the final summary.", { model: "psionic/inkling-2-mini" })
      await engine.waitForIdle()

      const postCompactTokens = Math.ceil(JSON.stringify(bodies[bodies.length - 1]).length / 4)
      expect(postCompactTokens).toBeLessThanOrEqual(12_000)
      expect(engine.getHarnessDiagnostics().compactionOvershootWarnings).toBe(0)
    } finally {
      await engine.close()
      await mock.close()
    }
  }, 30_000)
})
