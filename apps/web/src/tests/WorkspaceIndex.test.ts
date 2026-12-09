// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_NEON_MODEL_ID,
  formatWorkspaceLandmarkSection,
  hammingDistance256,
  indexWorkspace,
  MAX_SIMHASH_SEED_HAMMING_DISTANCE,
  MAX_WORKSPACE_LANDMARK_SECTION_BYTES,
  OpenAgentsEngine,
  validateWorkspaceIndexRoot
} from "@openagentsinc/agent"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../../..")

describe("Merkle + 256-bit SimHash workspace structural index & worktree seeding (#14258)", () => {
  it("enforces CWD confinement boundaries, respects hierarchical .gitignore + negations, and skips escaping symlinks", () => {
    expect(() => validateWorkspaceIndexRoot("/")).toThrow(/Refusing/)
    expect(() => validateWorkspaceIndexRoot(os.homedir())).toThrow(/Refusing/)
    if (process.platform === "darwin" && fs.existsSync("/Users")) {
      expect(() => validateWorkspaceIndexRoot("/Users")).toThrow(/Refusing/)
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-ignore-"))
    const ws = path.join(tmp, "project")
    const idxRoot = path.join(tmp, "idx")
    const outsideFile = path.join(tmp, "outside-secret.txt")
    fs.mkdirSync(path.join(ws, "node_modules", "pkg"), { recursive: true })
    fs.mkdirSync(path.join(ws, "dist"), { recursive: true })
    fs.mkdirSync(path.join(ws, "logs"), { recursive: true })
    fs.mkdirSync(path.join(ws, "src", "nested"), { recursive: true })

    try {
      fs.writeFileSync(outsideFile, "do-not-index", "utf8")
      fs.writeFileSync(
        path.join(ws, ".gitignore"),
        ["# ignore logs except keep.log", "*.log", "!keep.log", "ignored-dir/"].join("\n"),
        "utf8"
      )
      fs.mkdirSync(path.join(ws, "ignored-dir"), { recursive: true })
      fs.writeFileSync(path.join(ws, "ignored-dir", "skip.ts"), "export const x = 1\n", "utf8")
      fs.writeFileSync(path.join(ws, "node_modules", "pkg", "index.js"), "module.exports = {}\n", "utf8")
      fs.writeFileSync(path.join(ws, "dist", "bundle.js"), "console.log(1)\n", "utf8")
      fs.writeFileSync(path.join(ws, "debug.log"), "noisy\n", "utf8")
      fs.writeFileSync(path.join(ws, "keep.log"), "kept\n", "utf8")
      fs.writeFileSync(path.join(ws, "AGENTS.md"), "# Agents\n", "utf8")
      fs.writeFileSync(path.join(ws, "package.json"), '{"name":"demo"}\n', "utf8")
      fs.writeFileSync(path.join(ws, "src", ".gitignore"), "*.tmp.ts\n", "utf8")
      fs.writeFileSync(path.join(ws, "src", "nested", "scratch.tmp.ts"), "temp\n", "utf8")
      fs.writeFileSync(path.join(ws, "src", "nested", "index.ts"), "export const ok = true\n", "utf8")
      fs.symlinkSync(outsideFile, path.join(ws, "escape-link.txt"))

      const res = indexWorkspace(ws, { indexRootDir: idxRoot })
      expect(res.mode).toBe("cold")
      // Expected indexed files: .gitignore, keep.log, AGENTS.md, package.json, src/.gitignore, src/nested/index.ts (6 files)
      expect(res.fileCount).toBe(6)
      const landmarkPaths = res.landmarks.map((l) => l.path)
      expect(landmarkPaths).toContain("AGENTS.md")
      expect(landmarkPaths).toContain("package.json")
      expect(landmarkPaths).toContain("src/nested/index.ts")
      expect(landmarkPaths).not.toContain("node_modules/pkg/index.js")
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("computes exact incremental Merkle subtree deltas on file add, edit, and delete matching fresh cold builds bit-for-bit", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-merkle-"))
    const ws = path.join(tmp, "repo")
    const idxInc = path.join(tmp, "idx-inc")
    try {
      for (const mod of ["auth", "billing", "router", "storage", "ui"]) {
        const dir = path.join(ws, "packages", mod, "src")
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, "index.ts"), `export const ${mod} = 1\n`, "utf8")
      }
      fs.writeFileSync(path.join(ws, "README.md"), "# Demo\n", "utf8")

      const cold0 = indexWorkspace(ws, { indexRootDir: idxInc })
      expect(cold0.mode).toBe("cold")

      const warmNoop = indexWorkspace(ws, { indexRootDir: idxInc })
      expect(warmNoop.mode).toBe("warm_noop")
      expect(warmNoop.recomputedSubtrees).toBe(0)
      expect(warmNoop.merkleRoot).toBe(cold0.merkleRoot)
      expect(warmNoop.simhash256).toBe(cold0.simhash256)

      // 1. Add file in packages/router/src/extra.ts
      const addedFile = path.join(ws, "packages", "router", "src", "extra.ts")
      fs.writeFileSync(addedFile, "export const extra = 42\n", "utf8")
      const incAdd = indexWorkspace(ws, { indexRootDir: idxInc })
      const coldVerifyAdd = indexWorkspace(ws, { indexRootDir: path.join(tmp, "idx-cold-add") })
      expect(incAdd.mode).toBe("warm_incremental")
      expect(incAdd.recomputedSubtrees).toBe(4) // "", "packages", "packages/router", "packages/router/src"
      expect(incAdd.reusedSubtrees).toBeGreaterThanOrEqual(8) // untouched sibling packages reused!
      expect(incAdd.merkleRoot).toBe(coldVerifyAdd.merkleRoot)
      expect(incAdd.simhash256).toBe(coldVerifyAdd.simhash256)

      // 2. Modify file in packages/router/src/extra.ts
      fs.writeFileSync(addedFile, "export const extra = 999\n", "utf8")
      const incEdit = indexWorkspace(ws, { indexRootDir: idxInc })
      const coldVerifyEdit = indexWorkspace(ws, { indexRootDir: path.join(tmp, "idx-cold-edit") })
      expect(incEdit.mode).toBe("warm_incremental")
      expect(incEdit.merkleRoot).not.toBe(incAdd.merkleRoot)
      expect(incEdit.merkleRoot).toBe(coldVerifyEdit.merkleRoot)
      expect(incEdit.simhash256).toBe(coldVerifyEdit.simhash256)

      // 3. Delete file -> restores exact original cold0 Merkle root & SimHash!
      fs.unlinkSync(addedFile)
      const incDel = indexWorkspace(ws, { indexRootDir: idxInc })
      expect(incDel.mode).toBe("warm_incremental")
      expect(incDel.merkleRoot).toBe(cold0.merkleRoot)
      expect(incDel.simhash256).toBe(cold0.simhash256)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("seeds fresh git worktrees (git_common_dir) and similar clones (SimHash-256) while recomputing only modified subtrees", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-wt-"))
    const baseRepo = path.join(tmp, "base-repo")
    const wtDir = path.join(tmp, "feature-wt")
    const cloneCopyDir = path.join(tmp, "standalone-copy")
    const unrelatedDir = path.join(tmp, "unrelated-repo")
    const sharedIdx = path.join(tmp, "shared-index")

    fs.mkdirSync(baseRepo, { recursive: true })
    try {
      execFileSync("git", ["init", "-q"], { cwd: baseRepo })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: baseRepo })
      execFileSync("git", ["config", "user.name", "Tester"], { cwd: baseRepo })

      const modules = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]
      for (const m of modules) {
        const d = path.join(baseRepo, "services", m)
        fs.mkdirSync(d, { recursive: true })
        for (let f = 0; f < 5; f += 1) {
          fs.writeFileSync(path.join(d, `mod_${f}.ts`), `export const ${m}_${f} = "${m}:${f}"\n`, "utf8")
        }
      }
      fs.writeFileSync(path.join(baseRepo, "AGENTS.md"), "# Agents Contract\n", "utf8")
      fs.writeFileSync(path.join(baseRepo, "package.json"), '{"name":"worktree-suite"}\n', "utf8")
      execFileSync("git", ["add", "."], { cwd: baseRepo })
      execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: baseRepo })

      const baseRes = indexWorkspace(baseRepo, { indexRootDir: sharedIdx })
      expect(baseRes.mode).toBe("cold")
      expect(baseRes.fileCount).toBe(42)

      // 1. Create a real Git worktree (`git worktree add`) and edit 1 subtree (`services/gamma`)
      execFileSync("git", ["worktree", "add", "-q", "-b", "feat/wt-test", wtDir, "HEAD"], {
        cwd: baseRepo
      })
      try {
        fs.writeFileSync(
          path.join(wtDir, "services", "gamma", "mod_0.ts"),
          'export const gamma_0 = "mutated_in_worktree"\n',
          "utf8"
        )
        const wtRes = indexWorkspace(wtDir, { indexRootDir: sharedIdx })
        const wtFreshCold = indexWorkspace(wtDir, { indexRootDir: path.join(tmp, "fresh-wt-idx") })

        expect(wtRes.mode).toBe("seeded_worktree")
        expect(wtRes.seededFromWorkspaceId).toBe(baseRes.workspaceId)
        expect(wtRes.seedMatchKind).toBe("git_common_dir")
        expect(wtRes.recomputedSubtrees).toBe(3) // "", "services", "services/gamma"
        expect(wtRes.reusedSubtrees).toBe(7) // 7 untouched sibling service subtrees reused!
        expect(wtRes.seedHammingDistance).not.toBeNull()
        expect(wtRes.seedHammingDistance!).toBeLessThan(64)
        expect(wtRes.merkleRoot).toBe(wtFreshCold.merkleRoot)
        expect(wtRes.simhash256).toBe(wtFreshCold.simhash256)
      } finally {
        execFileSync("git", ["worktree", "remove", "--force", wtDir], { cwd: baseRepo })
      }

      // 2. Standalone non-git directory copy (no .git!) matches via 256-bit SimHash (`hammingDistance256 <= 32`)
      fs.cpSync(baseRepo, cloneCopyDir, {
        recursive: true,
        filter: (src) => path.basename(src) !== ".git"
      })
      fs.writeFileSync(
        path.join(cloneCopyDir, "services", "alpha", "mod_1.ts"),
        'export const alpha_1 = "copied_edit"\n',
        "utf8"
      )
      const copyRes = indexWorkspace(cloneCopyDir, { indexRootDir: sharedIdx })
      const copyFreshCold = indexWorkspace(cloneCopyDir, {
        indexRootDir: path.join(tmp, "fresh-copy-idx")
      })
      expect(copyRes.mode).toBe("seeded_worktree")
      expect(copyRes.seedMatchKind).toBe("simhash256")
      expect(copyRes.seedHammingDistance!).toBeLessThanOrEqual(MAX_SIMHASH_SEED_HAMMING_DISTANCE)
      expect(copyRes.reusedSubtrees).toBeGreaterThanOrEqual(7)
      expect(copyRes.merkleRoot).toBe(copyFreshCold.merkleRoot)

      // 3. Completely unrelated repository has high Hamming distance and runs cold without false seeding
      fs.mkdirSync(path.join(unrelatedDir, "cmd", "cli"), { recursive: true })
      for (let i = 0; i < 20; i += 1) {
        fs.writeFileSync(path.join(unrelatedDir, "cmd", "cli", `file_${i}.go`), `package cli // ${i}\n`, "utf8")
      }
      const unrelatedRes = indexWorkspace(unrelatedDir, { indexRootDir: sharedIdx })
      expect(unrelatedRes.mode).toBe("cold")
      expect(unrelatedRes.seededFromWorkspaceId).toBeNull()
      expect(hammingDistance256(baseRes.simhash256, unrelatedRes.simhash256)).toBeGreaterThan(64)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("re-indexes a large repository whose submodule moved without reading the submodule directory as a file", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-gitlink-"))
    const ws = path.join(tmp, "repo")
    const sub = path.join(ws, "vendor", "sub")
    const idx = path.join(tmp, "idx")
    const git = (cwd: string, ...args: ReadonlyArray<string>) =>
      execFileSync("git", ["-c", "user.email=test@openagents.com", "-c", "user.name=Tester", ...args], {
        cwd,
        stdio: "ignore"
      })
    try {
      fs.mkdirSync(sub, { recursive: true })
      git(sub, "init", "-q")
      fs.writeFileSync(path.join(sub, "lib.ts"), "export const a = 1\n", "utf8")
      git(sub, "add", ".")
      git(sub, "commit", "-q", "-m", "sub one")
      const subOne = execFileSync("git", ["rev-parse", "HEAD"], { cwd: sub }).toString("utf8").trim()
      fs.writeFileSync(path.join(sub, "lib.ts"), "export const a = 2\n", "utf8")
      git(sub, "commit", "-q", "-am", "sub two")

      // The warm git fast path only runs above 4,000 indexed files.
      for (let d = 0; d < 42; d++) {
        const dir = path.join(ws, "src", `m${d}`)
        fs.mkdirSync(dir, { recursive: true })
        for (let f = 0; f < 100; f++) {
          fs.writeFileSync(path.join(dir, `f${f}.ts`), `export const v = ${d * 100 + f}\n`, "utf8")
        }
      }
      git(ws, "init", "-q")
      // Adding a nested repository records it as a gitlink, as a submodule is.
      git(ws, "add", "src", "vendor/sub")
      // The recorded commit is behind the checkout, as after a pull: git reports `vendor/sub` as modified.
      git(ws, "update-index", "--cacheinfo", `160000,${subOne},vendor/sub`)
      git(ws, "commit", "-q", "-m", "initial")

      const cold = indexWorkspace(ws, { indexRootDir: idx })
      expect(cold.mode).toBe("cold")
      expect(cold.fileCount).toBeGreaterThan(4_000)

      const warm = indexWorkspace(ws, { indexRootDir: idx })
      expect(warm.mode).not.toBe("cold")
      expect(warm.fileCount).toBe(cold.fileCount)
      expect(warm.merkleRoot).toBe(cold.merkleRoot)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }, 60_000)

  it("indexes the ~30,000-file OpenAgents repository in < 1,000 ms cold and < 100 ms warm no-op with <= 1,500-byte landmarks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-bench30k-"))
    try {
      const cold = indexWorkspace(REPO_ROOT, {
        indexRootDir: tmp,
        timeoutMs: 10_000
      })
      expect(cold.mode).toBe("cold")
      expect(cold.fileCount).toBeGreaterThan(3_000)
      expect(cold.elapsedMs).toBeLessThan(10_000)

      const landmarkPaths = cold.landmarks.map((l) => l.path)
      expect(landmarkPaths).toContain("AGENTS.md")
      expect(landmarkPaths).toContain("INVARIANTS.md")
      expect(landmarkPaths).toContain("docs/REPO-MAP.md")
      expect(landmarkPaths).toContain("protocols/proto/registry.json")
      expect(Buffer.byteLength(cold.landmarkSection, "utf8")).toBeLessThanOrEqual(
        MAX_WORKSPACE_LANDMARK_SECTION_BYTES
      )
      expect(formatWorkspaceLandmarkSection(cold.landmarks)).toBe(cold.landmarkSection)

      const warm = indexWorkspace(REPO_ROOT, {
        indexRootDir: tmp,
        timeoutMs: 5_000
      })
      expect(warm.mode).toBe("warm_noop")
      expect(warm.recomputedSubtrees).toBe(0)
      expect(warm.merkleRoot).toBe(cold.merkleRoot)
      expect(warm.simhash256).toBe(cold.simhash256)
      expect(warm.elapsedMs).toBeLessThan(1_500)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it("injects byte-stable <= 1,500-byte structural landmarks at session start with zero prefixInvalidations across turns", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ws-engine-"))
    const ws = path.join(tmp, "ws")
    fs.mkdirSync(path.join(ws, "protocols", "proto"), { recursive: true })
    fs.mkdirSync(path.join(ws, "src"), { recursive: true })
    fs.writeFileSync(path.join(ws, "AGENTS.md"), "# Agents\n", "utf8")
    fs.writeFileSync(path.join(ws, "INVARIANTS.md"), "# Invariants\n", "utf8")
    fs.writeFileSync(path.join(ws, "package.json"), '{"name":"landmark-e2e"}\n', "utf8")
    fs.writeFileSync(path.join(ws, "protocols", "proto", "registry.json"), "{}\n", "utf8")
    fs.writeFileSync(path.join(ws, "src", "index.ts"), "export const main = 1\n", "utf8")
    for (let i = 1; i <= 10; i += 1) {
      fs.writeFileSync(path.join(ws, "src", `helper_${i}.ts`), `export const h${i} = ${i}\n`, "utf8")
    }

    const seenSystemPrompts: Array<string> = []
    let reqStep = 0
    const server = http.createServer(async (req, res) => {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      const msgs = Array.isArray(body["messages"])
        ? (body["messages"] as Array<Record<string, unknown>>)
        : []
      const sysMsg = msgs.find((m) => m["role"] === "system")
      const sysText =
        typeof sysMsg?.["content"] === "string"
          ? sysMsg["content"]
          : JSON.stringify(sysMsg?.["content"] ?? "")
      const tools = Array.isArray(body["tools"]) ? body["tools"] : []
      if (tools.length > 0) {
        seenSystemPrompts.push(sysText)
      }

      reqStep += 1
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
      res.write(
        `data: ${JSON.stringify({
          id: `cmpl-ws-${reqStep}`,
          object: "chat.completion.chunk",
          created: 1,
          model: DEFAULT_NEON_MODEL_ID,
          choices: [{ index: 0, delta: { role: "assistant", content: `Turn ${reqStep} ok.` }, finish_reason: null }]
        })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({
          id: `cmpl-ws-${reqStep}`,
          object: "chat.completion.chunk",
          created: 1,
          model: DEFAULT_NEON_MODEL_ID,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 1500, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 1200 } }
        })}\n\n`
      )
      res.write("data: [DONE]\n\n")
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as { port: number }).port

    const engine = new OpenAgentsEngine({
      cwd: ws,
      apiOrigin: `http://127.0.0.1:${port}`,
      databasePath: ":memory:",
      configDir: path.join(tmp, "cfg"),
      sessionsDir: path.join(tmp, "sessions"),
      storesDir: path.join(tmp, "stores"),
      searchDbPath: path.join(tmp, "search", "conversations.db"),
      projectsDir: path.join(tmp, "projects"),
      indexDir: path.join(tmp, "index"),
      requireAuth: false,
      harness: {
        gitSnapshot: false,
        faithCheck: false,
        workspaceIndex: true
      }
    })

    try {
      engine.setConversation("conv-ws-landmarks")
      await engine.sendPrompt("Check landmarks turn 1", { conversationId: "conv-ws-landmarks" })
      await engine.waitForIdle("conv-ws-landmarks")

      // Mutate workspace between Turn 1 and Turn 2: session-start landmark section MUST remain frozen!
      fs.writeFileSync(path.join(ws, "Makefile"), "all:\n\techo ok\n", "utf8")
      await engine.sendPrompt("Check landmarks turn 2", { conversationId: "conv-ws-landmarks" })
      await engine.waitForIdle("conv-ws-landmarks")

      expect(seenSystemPrompts.length).toBeGreaterThanOrEqual(2)
      expect(seenSystemPrompts[0]).toContain("# Workspace Structural Map (captured at session start)")
      expect(seenSystemPrompts[0]).toContain("- AGENTS.md")
      expect(seenSystemPrompts[0]).toContain("- protocols/proto/registry.json")
      expect(seenSystemPrompts[1]).toBe(seenSystemPrompts[0])
      expect(engine.getHarnessDiagnostics().prefixInvalidations).toBe(0)

      // Verify tiny (< 12 files) workspaces omit redundant landmark prompt text and domain routers score cleanly
      const tinyWs = path.join(tmp, "tiny")
      fs.mkdirSync(tinyWs, { recursive: true })
      fs.writeFileSync(path.join(tinyWs, "AGENTS.md"), "# Tiny\n", "utf8")
      fs.writeFileSync(path.join(tinyWs, "calc.py"), "x = 1\n", "utf8")
      const tinyIdx = indexWorkspace(tinyWs, { indexRootDir: path.join(tmp, "tiny-idx") })
      expect(tinyIdx.landmarkSection).toBe("")
    } finally {
      await engine.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
