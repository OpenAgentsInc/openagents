// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Wave D1 streaming LoopbackProviderProxy v2, <agent_q_delegation_brief> & QSovereignDelegateOrchestrator tests)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  QClassEModuleRegistry,
  QSovereignDelegateOrchestrator,
  buildSanitizedDelegateEnv,
  compileSovereignDelegationBrief,
  createInitialSymbolicStateLedger,
  createLoopbackProviderProxy,
  parseUnifiedDiffHunks,
  prepareIsolatedAntigravityHome,
  verifyUnifiedDiffWithClassE
} from "../src/index.ts"

const cleanupPaths: Array<string> = []
afterEach(() => {
  while (cleanupPaths.length > 0) {
    fs.rmSync(cleanupPaths.pop()!, { recursive: true, force: true })
  }
})

const initTempGitRepo = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanupPaths.push(dir)
  fs.mkdirSync(path.join(dir, "src"), { recursive: true })
  fs.writeFileSync(
    path.join(dir, "src", "math.mjs"),
    ["export function add(a, b) {", "  return a - b;", "}", ""].join("\n"),
    "utf8"
  )
  fs.writeFileSync(
    path.join(dir, "verify.mjs"),
    [
      "import { add } from './src/math.mjs';",
      "if (add(2, 3) !== 5) { console.error('MATH_FAIL:', add(2, 3)); process.exit(1); }",
      "console.log('MATH_OK');"
    ].join("\n"),
    "utf8"
  )
  execFileSync("git", ["init", "-q"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "d1@openagents.local"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "Wave D1"], { cwd: dir })
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-qm", "initial"], { cwd: dir })
  return dir
}

describe("Wave D1 (#14404) — Streaming LoopbackProviderProxy v2, <agent_q_delegation_brief> & Hardened Worktree Patch Landing", () => {
  it("streams SSE chunks immediately without arrayBuffer buffering, routes /anthropic/* and /gemini/*, and aborts active streams on revokeToken", async () => {
    const capturedHeaders: Record<string, Record<string, string>> = {}
    const capturedUrls: Array<string> = []
    let releaseSecondChunk: (() => void) | null = null

    const upstream = http.createServer((req, res) => {
      const url = req.url ?? "/"
      capturedUrls.push(url)
      const hdrs: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") hdrs[k] = v
      }
      capturedHeaders[url] = hdrs

      if (url === "/v1/messages") {
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write('event: message_start\ndata: {"chunk":1}\n\n')
        releaseSecondChunk = () => {
          res.write('event: message_stop\ndata: {"chunk":2}\n\n')
          res.end()
        }
        req.on("close", () => {
          releaseSecondChunk = null
        })
        return
      }

      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true, path: url }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()))
    const upPort = (upstream.address() as AddressInfo).port
    const upUrl = `http://127.0.0.1:${upPort}`

    const proxy = await createLoopbackProviderProxy({
      upstreamUrl: upUrl,
      resolveRealBearerSecret: () => "sk-openai-real-secret",
      anthropicUpstreamUrl: upUrl,
      resolveAnthropicSecret: () => "sk-ant-real-secret-999",
      geminiUpstreamUrl: upUrl,
      resolveGeminiSecret: () => "AIzaRealGeminiSecretParentOnly1234567890"
    })

    try {
      const tok = proxy.mintEphemeralToken(60_000)

      // 1. Streaming SSE on `/anthropic/v1/messages` delivers chunk 1 BEFORE upstream finishes chunk 2!
      const t0 = performance.now()
      const sseRes = await fetch(`${proxy.proxyBaseUrl}/anthropic/v1/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": tok,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "interleaved-thinking-2025-05-14"
        },
        body: JSON.stringify({ stream: true })
      })
      expect(sseRes.status).toBe(200)
      const reader = sseRes.body!.getReader()
      const firstRead = await reader.read()
      const firstChunkMs = performance.now() - t0
      const firstText = new TextDecoder().decode(firstRead.value)
      expect(firstText).toContain('"chunk":1')
      // Upstream has NOT called `res.end()` yet — proves zero `await upstreamRes.arrayBuffer()` buffering!
      expect(releaseSecondChunk).not.toBeNull()
      expect(firstChunkMs).toBeLessThan(500)

      // Verify Anthropic upstream received real secret & preserved anthropic headers, never oa_lbp_*
      expect(capturedHeaders["/v1/messages"]?.["x-api-key"]).toBe("sk-ant-real-secret-999")
      expect(capturedHeaders["/v1/messages"]?.["anthropic-version"]).toBe("2023-06-01")
      expect(capturedHeaders["/v1/messages"]?.["anthropic-beta"]).toBe(
        "interleaved-thinking-2025-05-14"
      )

      // Now revoke token mid-stream -> active SSE stream aborts immediately!
      proxy.revokeToken(tok)
      let endedOrAborted = false
      try {
        const secondRead = await reader.read()
        if (secondRead.done) endedOrAborted = true
      } catch {
        endedOrAborted = true
      }
      expect(endedOrAborted).toBe(true)

      // 2. Gemini route `/gemini/v1beta/models:streamGenerateContent?alt=sse&key=oa_lbp_...`
      const gemTok = proxy.mintEphemeralToken(60_000)
      const gemRes = await fetch(
        `${proxy.proxyBaseUrl}/gemini/v1beta/models/gemini-3.1-pro:generateContent?alt=sse&key=${gemTok}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [] })
        }
      )
      expect(gemRes.status).toBe(200)
      // Query `?key=oa_lbp_*` stripped from upstream URL and swapped for real `x-goog-api-key`
      expect(capturedUrls).toContain("/v1beta/models/gemini-3.1-pro:generateContent?alt=sse")
      expect(
        capturedHeaders["/v1beta/models/gemini-3.1-pro:generateContent?alt=sse"]?.[
          "x-goog-api-key"
        ]
      ).toBe("AIzaRealGeminiSecretParentOnly1234567890")
    } finally {
      await proxy.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it("prepares isolated 0700 GEMINI_HOME in api_key mode and strips GEMINI_API_KEY / ANTHROPIC_API_KEY in oauth mode", async () => {
    const isolated = await prepareIsolatedAntigravityHome()
    try {
      const stat = fs.statSync(isolated.geminiHomeDir)
      expect(stat.mode & 0o777).toBe(0o700)
      const settings = JSON.parse(fs.readFileSync(isolated.settingsPath, "utf8")) as {
        modelProvider: string
      }
      expect(settings).toEqual({ modelProvider: "gemini" })

      const agyApiKeyEnv = buildSanitizedDelegateEnv({
        proxyBaseUrl: "http://127.0.0.1:43123",
        ephemeralToken: "oa_lbp_ephem_1",
        delegate: "antigravity",
        authMode: "api_key",
        isolatedGeminiHomeDir: isolated.geminiHomeDir,
        baseEnv: {
          PATH: "/usr/bin",
          GEMINI_API_KEY: "AIzaMustNeverLeakRealKey00000000000000",
          ANTHROPIC_API_KEY: "sk-ant-must-not-leak-0000000000"
        }
      })
      expect(agyApiKeyEnv["SSH_CONNECTION"]).toBe("1")
      expect(agyApiKeyEnv["GIT_TERMINAL_PROMPT"]).toBe("0")
      expect(agyApiKeyEnv["GEMINI_HOME"]).toBe(isolated.geminiHomeDir)
      expect(agyApiKeyEnv["GOOGLE_GEMINI_BASE_URL"]).toBe("http://127.0.0.1:43123/gemini")
      expect(agyApiKeyEnv["GEMINI_API_KEY"]).toBe("oa_lbp_ephem_1")
      expect(agyApiKeyEnv["ANTHROPIC_API_KEY"]).toBeUndefined()

      const agyOauthEnv = buildSanitizedDelegateEnv({
        delegate: "antigravity",
        authMode: "oauth",
        baseEnv: {
          PATH: "/usr/bin",
          GEMINI_API_KEY: "AIzaMustBeStrippedSoOAuthIsNotHijacked12345"
        }
      })
      expect(agyOauthEnv["GEMINI_API_KEY"]).toBeUndefined()
      expect(agyOauthEnv["GOOGLE_GEMINI_BASE_URL"]).toBeUndefined()
      expect(agyOauthEnv["SSH_CONNECTION"]).toBe("1")

      const claudeCliEnv = buildSanitizedDelegateEnv({
        delegate: "claude",
        authMode: "cli_login",
        baseEnv: {
          PATH: "/usr/bin",
          ANTHROPIC_API_KEY: "sk-ant-must-be-stripped-for-max-login-12345"
        }
      })
      expect(claudeCliEnv["ANTHROPIC_API_KEY"]).toBeUndefined()
      expect(claudeCliEnv["ANTHROPIC_BASE_URL"]).toBeUndefined()
    } finally {
      await isolated.cleanup()
    }
  })

  it("compiles <agent_q_delegation_brief> with scrubbed ledger invariants/dead-ends and validates real unified diff hunks via Class-E", async () => {
    const baseLedger = createInitialSymbolicStateLedger("Fix math module", ["node verify.mjs"])
    const ledger = {
      ...baseLedger,
      compactionImmuneConstraints: [
        { scopePath: "src/", rule: "Never leak sk-proj-1234567890abcdefghijklmnop" }
      ],
      confirmedInvariants: [
        { id: "inv_1", fact: "ESM module exports add(a, b)", witnessSeq: 2 }
      ],
      falsifiedDeadEnds: [
        {
          approachSignature: "edit:src/math.mjs:return a*b",
          counterexampleSummary: "Multiplication failed add(2,3)===5",
          witnessSeq: 4
        }
      ],
      subgoals: [
        {
          id: "sg_1",
          title: "Fix addition operator",
          verifyCommand: "node verify.mjs",
          status: "in_progress" as const
        }
      ]
    }

    const brief = compileSovereignDelegationBrief({
      taskPrompt: "Fix src/math.mjs without exposing token ghp_1234567890abcdefghijklmnopqrstuv",
      description: "Fix math addition",
      mode: "worktree_patch",
      verifyCommand: "node verify.mjs",
      ledger,
      parentCwd: "/tmp/repo",
      worktreeDir: "/tmp/repo-wt"
    })

    expect(brief.secretsRedactedCount).toBe(2)
    expect(brief.fullPrompt).toContain("<agent_q_delegation_brief>")
    expect(brief.fullPrompt).toContain("confirmed_invariants:")
    expect(brief.fullPrompt).toContain("falsified_dead_ends_do_not_repeat:")
    expect(brief.fullPrompt).toContain("Multiplication failed add(2,3)===5")
    expect(brief.fullPrompt).not.toContain("sk-proj-")
    expect(brief.fullPrompt).not.toContain("ghp_")

    const classE = new QClassEModuleRegistry()
    const validDiff = [
      "diff --git a/src/math.mjs b/src/math.mjs",
      "--- a/src/math.mjs",
      "+++ b/src/math.mjs",
      "@@ -2,1 +2,1 @@",
      "-  return a - b;",
      "+  return a + b;",
      "diff --git a/src/extra.mjs b/src/extra.mjs",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/extra.mjs",
      "@@ -0,0 +1,2 @@",
      "+export const EXTRA = 1;",
      "+export const TWO = 2;"
    ].join("\n")

    const parsed = parseUnifiedDiffHunks(validDiff)
    expect(parsed.changedFiles).toEqual(["src/math.mjs", "src/extra.mjs"])
    expect(parsed.hunks).toHaveLength(2)

    const okRes = await verifyUnifiedDiffWithClassE({
      unifiedDiff: validDiff,
      resolvePreImageLineCount: async (rel) => (rel === "src/math.mjs" ? 3 : 0),
      classEExecutor: classE
    })
    expect(okRes.ok).toBe(true)
    expect(okRes.hunksVerified).toBe(2)
    expect(okRes.sha256Receipt).toHaveLength(64)

    // Corrupted out-of-bounds hunk (`@@ -50,10 +50,2 @@` on a 3-line file) MUST be refused by Class-E!
    const badDiff = [
      "--- a/src/math.mjs",
      "+++ b/src/math.mjs",
      "@@ -50,10 +50,2 @@",
      "-bad",
      "+worse"
    ].join("\n")
    const badRes = await verifyUnifiedDiffWithClassE({
      unifiedDiff: badDiff,
      resolvePreImageLineCount: async () => 3,
      classEExecutor: classE
    })
    expect(badRes.ok).toBe(false)
    expect(badRes.reason).toContain("class_e_hunk_out_of_bounds")
  })

  it("overlays uncommitted parent files, executes 1-shot Judge Channel-Break repair, lands verified patches, and preserves failed worktrees", async () => {
    const repo = initTempGitRepo("oa-d1-orch-")

    // Uncommitted parent modification + untracked file MUST be visible inside the delegate worktree!
    fs.writeFileSync(path.join(repo, "UNTRACKED_NOTE.txt"), "parent-untracked-context\n", "utf8")

    const recordedDeadEnds: Array<{ approachSignature: string; counterexampleSummary: string }> = []
    let turnCount = 0

    const orchestrator = new QSovereignDelegateOrchestrator({
      classEExecutor: new QClassEModuleRegistry(),
      onRecordFalsifiedDeadEnd: (entry) => {
        recordedDeadEnds.push(entry)
      },
      runDelegateTurn: async (input) => {
        turnCount += 1
        // Confirm parent untracked overlay arrived inside isolated worktree!
        expect(fs.readFileSync(path.join(input.cwd, "UNTRACKED_NOTE.txt"), "utf8")).toBe(
          "parent-untracked-context\n"
        )
        expect(input.cwd).not.toBe(repo)
        expect(input.systemBriefXml).toContain("<agent_q_delegation_brief>")

        if (input.target === "claude") {
          fs.writeFileSync(
            path.join(input.cwd, "src", "math.mjs"),
            "export function add(a, b) { return 999; }\n",
            "utf8"
          )
          return {
            subagentId: "ext_claude_fail_01",
            providerSessionId: "claude_ses_fail",
            model: "claude-sonnet-4-6",
            summaryText: "Wrote broken implementation",
            costUsd: 0.01
          }
        }

        // First attempt writes wrong constant -> triggers 1-shot `Judge Channel-Break` repair!
        if (turnCount === 1) {
          fs.writeFileSync(
            path.join(input.cwd, "src", "math.mjs"),
            "export function add(a, b) { return a * b; }\n",
            "utf8"
          )
          return {
            subagentId: "ext_agy_01",
            providerSessionId: "agy_ses_01",
            model: "gemini-3.1-pro-high",
            summaryText: "First pass edit",
            costUsd: 0
          }
        }

        // Second pass receives objective failure output and fixes the bug!
        expect(input.prompt).toContain("[Q Judge Channel-Break")
        expect(input.prompt).toContain("MATH_FAIL")
        expect(input.existingSubagentId).toBe("ext_agy_01")
        fs.writeFileSync(
          path.join(input.cwd, "src", "math.mjs"),
          "export function add(a, b) { return a + b; }\n",
          "utf8"
        )
        fs.writeFileSync(
          path.join(input.cwd, "src", "helper.mjs"),
          "export const VERSION = 2;\n",
          "utf8"
        )
        return {
          subagentId: "ext_agy_01",
          providerSessionId: "agy_ses_01",
          model: "gemini-3.1-pro-high",
          summaryText: "Fixed add(a, b) after objective verify feedback",
          costUsd: 0
        }
      }
    })

    // Case A: Pass 1 fails `node verify.mjs`, 1-shot repair fixes it, patch lands cleanly on `repo`!
    const okOut = await orchestrator.delegate({
      parentSessionId: "ses_parent_q",
      target: "antigravity",
      prompt: "Fix add(a, b) in src/math.mjs and add src/helper.mjs",
      mode: "worktree_patch",
      verifyCommand: "node verify.mjs",
      repoRootCwd: repo
    })

    expect(okOut.ok).toBe(true)
    expect(okOut.receipt.handle).toBe("sub-01")
    expect(okOut.receipt.repairAttempted).toBe(true)
    expect(okOut.receipt.patchLandingStatus).toBe("applied_cleanly")
    expect(okOut.receipt.localVerifyExitCode).toBe(0)
    expect(okOut.receipt.changedFiles).toEqual(["src/helper.mjs", "src/math.mjs"])
    expect(okOut.receipt.worktreePath).toBeNull()
    expect(fs.readFileSync(path.join(repo, "src", "math.mjs"), "utf8")).toContain("return a + b;")
    expect(fs.readFileSync(path.join(repo, "src", "helper.mjs"), "utf8")).toContain("VERSION = 2")

    // Case B: Persistent verification failure preserves worktree without mutating `repo` and records falsifiedDeadEnds!
    const failOut = await orchestrator.delegate({
      parentSessionId: "ses_parent_q",
      target: "claude",
      prompt: "ALWAYS_FAIL_TASK in src/math.mjs",
      mode: "worktree_patch",
      verifyCommand: "node verify.mjs",
      repoRootCwd: repo
    })

    expect(failOut.ok).toBe(false)
    expect(failOut.receipt.handle).toBe("sub-02")
    expect(failOut.receipt.repairAttempted).toBe(true)
    expect(failOut.receipt.patchLandingStatus).toBe("kept_worktree_verify_failed")
    expect(failOut.receipt.worktreePath).toBeTruthy()
    cleanupPaths.push(failOut.receipt.worktreePath!)
    expect(fs.existsSync(failOut.receipt.worktreePath!)).toBe(true)
    // Main repo MUST remain untouched (`return a + b;`, NOT `return 999;`)!
    expect(fs.readFileSync(path.join(repo, "src", "math.mjs"), "utf8")).toContain("return a + b;")
    expect(recordedDeadEnds).toHaveLength(1)
    expect(recordedDeadEnds[0]?.approachSignature).toContain("delegate:claude:worktree_patch")
  })
})
