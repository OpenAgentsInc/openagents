import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { PsionicMemoryStore } from "../src/chat/memoryStore.ts"
import { BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS, type ChatEndpoint } from "../src/chat/provider.ts"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  MemoryConsolidator,
  createPeriodicConsolidationScheduler,
  parseLocalLlmConsolidationPlan
} from "../src/memory/consolidation.ts"
import {
  discoverLegacyMemoryFiles,
  extractTurnMemoriesWithLocalLlm,
  parseLocalLlmExtractedFacts,
  readLegacyMemoryEntries
} from "../src/memory/extraction.ts"

function withTempWorkspace<T>(
  fn: (dirs: { readonly root: string; readonly home: string; readonly memoryDir: string; readonly repo: string }) => Promise<T> | T
): () => Promise<void> {
  return async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w3g-mem-"))
    const home = path.join(root, "home")
    const memoryDir = path.join(root, "memory")
    const repo = path.join(root, "repo-alpha")
    fs.mkdirSync(home, { recursive: true })
    fs.mkdirSync(memoryDir, { recursive: true })
    fs.mkdirSync(repo, { recursive: true })
    try {
      await fn({ root, home, memoryDir, repo })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}

describe("Wave 3G — Local-LLM Auto-Memory Extraction, Consolidation & Legacy Read-Compat", () => {
  it(
    "extracts structured memories via injectable local LLM with 0-retry preset and enforces fail-closed secret scanning",
    withTempWorkspace(async ({ memoryDir, repo }) => {
      const store = new PsionicMemoryStore({
        cwd: repo,
        memoryDir,
        sessionId: "sess-llm-1",
        enabled: true
      })

      let observedRetries: number | undefined
      const res = await extractTurnMemoriesWithLocalLlm(
        {
          userPrompt: "In this repo we always run pnpm check before committing changes.",
          assistantResponse: "Understood, I will run pnpm check before committing.",
          sessionId: "sess-llm-1",
          turnNumber: 1,
          editedFiles: ["src/index.ts"]
        },
        {
          memoryStore: store,
          memoryDir,
          callLocalLlm: async ({ retryOptions }) => {
            observedRetries = retryOptions.maxRetries
            return [
              "```json",
              JSON.stringify([
                {
                  type: "project",
                  scope: "project",
                  key: "precommit_check",
                  value: "Run pnpm check before committing changes in this repo.",
                  confidence: 0.92
                },
                {
                  type: "project",
                  scope: "project",
                  key: "leaked_token",
                  value: "Deploy token is ghp_1234567890abcdefghijklmnop123456",
                  confidence: 0.95
                }
              ]),
              "```"
            ].join("\n")
          }
        }
      )

      expect(observedRetries).toBe(BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS.maxRetries)
      expect(res.strategy).toBe("llm")
      expect(res.llmCandidateCount).toBe(2)
      expect(res.persisted).toHaveLength(1)
      expect(res.persisted[0]?.key).toBe("precommit_check")
      expect(res.rejectedSecrets).toHaveLength(1)
      expect(res.rejectedSecrets[0]?.key).toBe("leaked_token")

      // Verify persisted fact is readable from store and secret was never written
      const activeKeys = store.listActiveFacts().map((f) => f.key)
      expect(activeKeys).toContain("precommit_check")
      expect(activeKeys).not.toContain("leaked_token")
    })
  )

  it(
    "falls back gracefully to deterministic heuristic extraction when local LLM is offline, and rejects non-loopback endpoints",
    withTempWorkspace(async ({ memoryDir, repo }) => {
      const store = new PsionicMemoryStore({
        cwd: repo,
        memoryDir,
        sessionId: "sess-offline",
        enabled: true
      })

      const fallbackRes = await extractTurnMemoriesWithLocalLlm(
        {
          userPrompt: "Always run vitest with maxWorkers=2 on this machine.",
          assistantResponse: "Got it.",
          sessionId: "sess-offline",
          turnNumber: 2
        },
        {
          memoryStore: store,
          memoryDir,
          callLocalLlm: async () => {
            throw new Error("connect ECONNREFUSED 127.0.0.1:8093")
          }
        }
      )
      expect(fallbackRes.strategy).toBe("heuristic-fallback")
      expect(fallbackRes.llmError).toContain("ECONNREFUSED")
      expect(fallbackRes.persisted.length).toBeGreaterThanOrEqual(1)
      expect(fallbackRes.persisted[0]?.type).toBe("feedback")
    })
  )

  it.skipIf(isCloudFeatureEnabled())(
    "rejects non-loopback endpoints fail-closed during memory extraction in local profile",
    withTempWorkspace(async ({ memoryDir, repo }) => {
      const store = new PsionicMemoryStore({
        cwd: repo,
        memoryDir,
        sessionId: "sess-remote",
        enabled: true
      })

      // Non-loopback endpoint MUST fail closed immediately
      const remoteEndpoint: ChatEndpoint = {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "https://example.invalid/v1",
        model: "local/pq4a"
      }
      await expect(
        extractTurnMemoriesWithLocalLlm(
          {
            userPrompt: "Remember this project uses Effect v4.",
            assistantResponse: "Noted.",
            sessionId: "sess-remote",
            turnNumber: 1
          },
          {
            memoryStore: store,
            memoryDir,
            endpoint: remoteEndpoint
          }
        )
      ).rejects.toThrow()
    })
  )

  it("parses JSON extraction arrays and consolidation plans defensively", () => {
    expect(parseLocalLlmExtractedFacts("not json at all")).toEqual([])
    expect(parseLocalLlmExtractedFacts('[{"type":"invalid","value":"skip"},{"type":"user","value":"Prefers concise diffs"}]')).toHaveLength(1)
    expect(parseLocalLlmConsolidationPlan("invalid")).toBeUndefined()
    const plan = parseLocalLlmConsolidationPlan(
      '{"merges":[{"scope":"project","keepKey":"k1","mergedValue":"Merged rule","dropKeys":["k2"]}],"drops":[]}'
    )
    expect(plan?.merges).toHaveLength(1)
    expect(plan?.merges[0]?.dropKeys).toEqual(["k2"])
  })

  it(
    "runs local-LLM semantic consolidation with secret blocking, hallucinated-key filtering, offline fallback, and periodic scheduler",
    withTempWorkspace(async ({ memoryDir, repo }) => {
      const store = new PsionicMemoryStore({
        cwd: repo,
        memoryDir,
        sessionId: "sess-cons",
        enabled: true
      })

      store.remember({ scope: "project", key: "test_runner_a", value: "Use vitest for unit tests" })
      store.remember({ scope: "project", key: "test_runner_b", value: "Run tests with vitest local config" })
      store.remember({ scope: "project", key: "build_tool", value: "Use pnpm for workspace builds" })

      const consolidator = new MemoryConsolidator({
        memoryStore: store,
        memoryDir,
        minIntervalMs: 0,
        minSessions: 1,
        localLlm: {
          callLocalLlm: async () =>
            JSON.stringify({
              merges: [
                {
                  scope: "project",
                  keepKey: "test_runner_a",
                  mergedValue: "Use vitest with vitest.local.config.ts for unit tests",
                  dropKeys: ["test_runner_b", "nonexistent_hallucinated_key"]
                },
                {
                  scope: "project",
                  keepKey: "build_tool",
                  mergedValue: "Secret is sk-live-1234567890abcdefghijklmnop",
                  dropKeys: ["test_runner_a"]
                }
              ],
              drops: [{ scope: "project", key: "hallucinated_drop", reason: "fake" }]
            })
        }
      })

      consolidator.recordSessionActivity("sess-cons")
      const runRes = await consolidator.run({ force: true })
      expect(runRes.ran).toBe(true)
      expect(runRes.llmStrategy).toBe("llm")
      expect(runRes.llmMergedKeys).toEqual(["test_runner_a"])
      expect(runRes.deduplicatedKeys).toContain("test_runner_b")
      expect(runRes.deduplicatedKeys).not.toContain("nonexistent_hallucinated_key")

      const factsByKey = new Map(store.listActiveFacts().map((f) => [f.key, f.value]))
      expect(factsByKey.get("test_runner_a")).toBe(
        "Use vitest with vitest.local.config.ts for unit tests"
      )
      expect(factsByKey.has("test_runner_b")).toBe(false)
      // Secret-bearing merge was rejected fail-closed so build_tool remained untouched
      expect(factsByKey.get("build_tool")).toBe("Use pnpm for workspace builds")

      // Offline fallback during consolidation still completes deterministic pass cleanly
      const offlineRun = await consolidator.run({
        force: true,
        localLlm: {
          callLocalLlm: async () => {
            throw new Error("server offline")
          }
        }
      })
      expect(offlineRun.ran).toBe(true)
      expect(offlineRun.llmStrategy).toBe("deterministic-fallback")
      expect(offlineRun.llmError).toContain("server offline")

      // Periodic scheduler triggers cleanly and disposes cleanly
      const scheduler = createPeriodicConsolidationScheduler({
        consolidator,
        intervalMs: 60_000
      })
      const forced = await scheduler.triggerNow({ force: true })
      expect(forced?.ran).toBe(true)
      scheduler.dispose()
      expect(scheduler.isDisposed()).toBe(true)
      expect(await scheduler.triggerNow({ force: true })).toBeUndefined()
    })
  )

  it(
    "reads legacy ~/.claude/projects/*/memory and ~/.openagents/ memory formats strictly read-only without mutating foreign files",
    withTempWorkspace(({ home, repo }) => {
      const slug = path.resolve(repo).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")
      const claudeMemDir = path.join(home, ".claude", "projects", slug, "memory")
      const otherClaudeDir = path.join(home, ".claude", "projects", "unrelated-other-repo", "memory")
      const oaMemDir = path.join(home, ".openagents", "memory")
      fs.mkdirSync(claudeMemDir, { recursive: true })
      fs.mkdirSync(otherClaudeDir, { recursive: true })
      fs.mkdirSync(oaMemDir, { recursive: true })

      const claudeFeedbackPath = path.join(claudeMemDir, "feedback_testing.md")
      const claudeFeedbackContent = [
        "---",
        "name: Integration testing rule",
        "description: Prefer real temp directories over mocked fs",
        "type: feedback",
        "---",
        "Always test file watchers with real temp directories."
      ].join("\n")
      fs.writeFileSync(claudeFeedbackPath, claudeFeedbackContent, "utf8")

      const claudeSecretPath = path.join(claudeMemDir, "leaked.md")
      const claudeSecretContent = "Production secret: sk-live-9876543210abcdefghijklmnop"
      fs.writeFileSync(claudeSecretPath, claudeSecretContent, "utf8")

      fs.writeFileSync(
        path.join(otherClaudeDir, "MEMORY.md"),
        "# Other Repo\nIrrelevant project memory.",
        "utf8"
      )

      const oaTopPath = path.join(home, ".openagents", "MEMORY.md")
      const oaTopContent = "# User Defaults\nPrefer concise TypeScript code."
      fs.writeFileSync(oaTopPath, oaTopContent, "utf8")

      const oaFactsJsonPath = path.join(oaMemDir, "facts.json")
      const oaFactsJsonContent = JSON.stringify({
        facts: [
          { key: "preferred_shell", type: "user", value: "User uses zsh on macOS." },
          { key: "bad_secret", type: "project", value: "ghp_secretsecretsecretsecretsecret12" }
        ]
      })
      fs.writeFileSync(oaFactsJsonPath, oaFactsJsonContent, "utf8")

      const discovered = discoverLegacyMemoryFiles({ homeDir: home, projectCwd: repo })
      expect(discovered.some((f) => f.source === "claude-legacy")).toBe(true)
      expect(discovered.some((f) => f.source === "openagents-legacy")).toBe(true)
      // Unrelated project slug is excluded when projectCwd is provided
      expect(discovered.some((f) => f.filePath.includes("unrelated-other-repo"))).toBe(false)

      const entries = readLegacyMemoryEntries({ homeDir: home, projectCwd: repo })
      expect(entries.every((e) => e.readOnly === true)).toBe(true)
      expect(entries.some((e) => e.title === "Integration testing rule" && e.type === "feedback")).toBe(true)
      expect(entries.some((e) => e.title === "User Defaults" && e.source === "openagents-legacy")).toBe(true)
      expect(entries.some((e) => e.title === "preferred_shell" && e.type === "user")).toBe(true)
      // Secret entries are filtered out fail-closed
      expect(entries.some((e) => e.content.includes("sk-live-"))).toBe(false)
      expect(entries.some((e) => e.content.includes("ghp_"))).toBe(false)

      // Foreign files remain 100% unmodified byte-for-byte
      expect(fs.readFileSync(claudeFeedbackPath, "utf8")).toBe(claudeFeedbackContent)
      expect(fs.readFileSync(claudeSecretPath, "utf8")).toBe(claudeSecretContent)
      expect(fs.readFileSync(oaTopPath, "utf8")).toBe(oaTopContent)
      expect(fs.readFileSync(oaFactsJsonPath, "utf8")).toBe(oaFactsJsonContent)
    })
  )
})
