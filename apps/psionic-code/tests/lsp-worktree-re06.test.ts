import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  SessionLspBridge,
  computeDiagnosticFingerprint,
  diffNetNewDiagnostics,
  type LspDiagnosticItem
} from "../src/tools/lspTools.ts"
import {
  ENTER_WORKTREE_TOOL_NAME,
  EXIT_WORKTREE_TOOL_NAME,
  createWorktreeTools,
  discardWorktreeFast,
  inspectWorktreeState,
  reapStaleDiscardedWorktrees,
  verifyLinkedWorktreeGitPointers
} from "../src/tools/worktreeTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return fs.realpathSync.native(dir)
}

function makeTempGitRepo(prefix = "psionic-re06-git-"): string {
  const repoDir = makeTempDir(prefix)
  execFileSync("git", ["init", "-q"], { cwd: repoDir })
  execFileSync("git", ["config", "user.email", "test@psionic.local"], { cwd: repoDir })
  execFileSync("git", ["config", "user.name", "Psionic Test"], { cwd: repoDir })
  fs.writeFileSync(path.join(repoDir, "README.md"), "# RE-06 Worktree Test\n", "utf8")
  execFileSync("git", ["add", "README.md"], { cwd: repoDir })
  execFileSync("git", ["commit", "-q", "-m", "initial commit"], { cwd: repoDir })
  return repoDir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup if detached background reaper is concurrently removing `.discarded`
      }
    }
  }
})

describe("RE-06 (#14905) — Net-New LSP Diagnostic Diff, Bidirectional .git Pointer Guard & O(1) .discarded Worktrees", () => {
  it("diffNetNewDiagnostics & SessionLspBridge isolate net-new edit errors from line-shifted baseline diagnostics", async () => {
    const ws = makeTempDir("psionic-re06-lsp-")
    fs.mkdirSync(path.join(ws, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(ws, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true
        }
      }),
      "utf8"
    )

    // Pre-existing legacy type error at line 5
    const legacyPath = path.join(ws, "src", "legacy.ts")
    fs.writeFileSync(
      legacyPath,
      [
        "export function okHelper(x: number): number {",
        "  return x * 2",
        "}",
        "// pre-existing baseline issue below",
        'export const legacyBroken: number = "pre-existing-string"',
        ""
      ].join("\n"),
      "utf8"
    )

    const bridge = new SessionLspBridge(ws)
    try {
      // Capture pre-edit baseline on `src/legacy.ts`
      const baseline = await Effect.runPromise(
        bridge.captureDiagnosticBaseline(["src/legacy.ts"])
      )
      expect(baseline.length).toBe(1)
      expect(baseline[0]?.code).toBe("TS2322")
      expect(baseline[0]?.line).toBe(5)

      // 1. Insert 3 clean lines at top -> shifts `legacyBroken` from line 5 to line 8, ZERO net-new errors!
      fs.writeFileSync(
        legacyPath,
        [
          "// new header comment 1",
          "// new header comment 2",
          "export const ADDED_CLEAN = 42",
          "export function okHelper(x: number): number {",
          "  return x * 2",
          "}",
          "// pre-existing baseline issue below",
          'export const legacyBroken: number = "pre-existing-string"',
          ""
        ].join("\n"),
        "utf8"
      )

      const shiftedOnly = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/legacy.ts")
      )
      expect(shiftedOnly.supported).toBe(true)
      expect(shiftedOnly.netNew).toEqual([])
      expect(shiftedOnly.preExisting.length).toBe(1)
      expect(shiftedOnly.preExisting[0]?.line).toBe(8)
      expect(shiftedOnly.deduplicated).toBe(true)
      expect(shiftedOnly.formattedBlock).toBeUndefined()

      // 2. Introduce a genuine net-new error at line 4 while keeping `legacyBroken` at line 9
      fs.writeFileSync(
        legacyPath,
        [
          "// new header comment 1",
          "// new header comment 2",
          "export const ADDED_CLEAN = 42",
          'export const newlyIntroducedBug: boolean = "not-a-boolean"',
          "export function okHelper(x: number): number {",
          "  return x * 2",
          "}",
          "// pre-existing baseline issue below",
          'export const legacyBroken: number = "pre-existing-string"',
          ""
        ].join("\n"),
        "utf8"
      )

      const withNetNew = await Effect.runPromise(
        bridge.collectPassivePostEditDiagnostics("src/legacy.ts")
      )
      expect(withNetNew.deduplicated).toBe(false)
      expect(withNetNew.netNew.length).toBe(1)
      expect(withNetNew.netNew[0]?.line).toBe(4)
      expect(withNetNew.preExisting.length).toBe(1)
      expect(withNetNew.preExisting[0]?.line).toBe(9)
      expect(withNetNew.formattedBlock).toContain("src/legacy.ts:4:")
      expect(withNetNew.formattedBlock).toContain("(1 pre-existing baseline diagnostic suppressed)")
      expect(withNetNew.formattedBlock).not.toContain("src/legacy.ts:9:")
    } finally {
      bridge.dispose()
    }
  })

  it("verifies bidirectional linked-worktree .git pointers and rejects symlink, cross-worktree, and cross-repo forgeries", () => {
    const repoA = makeTempGitRepo("psionic-re06-repoA-")
    const repoB = makeTempGitRepo("psionic-re06-repoB-")
    const wtRoot = makeTempDir("psionic-re06-wtroot-")

    const wt1 = path.join(wtRoot, "wt-1")
    const wt2 = path.join(wtRoot, "wt-2")
    const wtForeign = path.join(wtRoot, "wt-foreign")

    execFileSync("git", ["worktree", "add", "-b", "branch-1", wt1, "HEAD"], { cwd: repoA })
    execFileSync("git", ["worktree", "add", "-b", "branch-2", wt2, "HEAD"], { cwd: repoA })
    execFileSync("git", ["worktree", "add", "-b", "branch-foreign", wtForeign, "HEAD"], {
      cwd: repoB
    })

    // 1. Valid linked worktree passes bidirectional pointer verification
    const valid = verifyLinkedWorktreeGitPointers(wt1, { expectedRepoRoot: repoA })
    expect(valid.ok).toBe(true)
    if (!valid.ok) throw new Error(valid.error)
    expect(valid.worktreeEntryName).toBe("wt-1")

    // 2. Cross-repository forgery: `wtForeign` belongs to `repoB`, NOT `repoA`
    const crossRepo = verifyLinkedWorktreeGitPointers(wtForeign, { expectedRepoRoot: repoA })
    expect(crossRepo.ok).toBe(false)
    if (!crossRepo.ok) {
      expect(crossRepo.error).toContain("cross-repository")
    }

    // 3. Cross-worktree pointer hijack: `wt1/.git` rewritten to point at `wt2`'s admin gitdir
    const validWt2 = verifyLinkedWorktreeGitPointers(wt2, { expectedRepoRoot: repoA })
    expect(validWt2.ok).toBe(true)
    if (!validWt2.ok) throw new Error(validWt2.error)
    const originalWt1DotGit = fs.readFileSync(path.join(wt1, ".git"), "utf8")

    fs.writeFileSync(path.join(wt1, ".git"), `gitdir: ${validWt2.adminGitDir}\n`, "utf8")
    const crossWt = verifyLinkedWorktreeGitPointers(wt1, { expectedRepoRoot: repoA })
    expect(crossWt.ok).toBe(false)
    if (!crossWt.ok) {
      expect(crossWt.error).toContain("forged linked worktree pointer")
    }

    // `inspectWorktreeState` fails closed (`dirty: true`) when `.git` pointer is forged!
    const baseHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoA,
      encoding: "utf8"
    }).trim()
    const forgedInspection = inspectWorktreeState(wt1, baseHead, { expectedRepoRoot: repoA })
    expect(forgedInspection.dirty).toBe(true)
    expect(forgedInspection.statusLines[0]).toContain("[git-pointer-invalid]")

    // 4. `.git` pointing outside `<common>/worktrees/<name>` (e.g. arbitrary directory) is rejected
    const fakeDir = makeTempDir("psionic-re06-fakedir-")
    fs.writeFileSync(path.join(wt1, ".git"), `gitdir: ${fakeDir}\n`, "utf8")
    const outsideWorktrees = verifyLinkedWorktreeGitPointers(wt1)
    expect(outsideWorktrees.ok).toBe(false)

    // 5. Symlinked `.git` file is rejected immediately
    const targetFile = path.join(fakeDir, "target-gitdir")
    fs.writeFileSync(targetFile, originalWt1DotGit, "utf8")
    fs.rmSync(path.join(wt1, ".git"), { force: true })
    fs.symlinkSync(targetFile, path.join(wt1, ".git"))
    const symlinkCheck = verifyLinkedWorktreeGitPointers(wt1, { expectedRepoRoot: repoA })
    expect(symlinkCheck.ok).toBe(false)
    if (!symlinkCheck.ok) {
      expect(symlinkCheck.error).toContain("symbolic link")
    }

    // Restore valid `.git` file for clean teardown
    fs.rmSync(path.join(wt1, ".git"), { force: true })
    fs.writeFileSync(path.join(wt1, ".git"), originalWt1DotGit, "utf8")
    expect(verifyLinkedWorktreeGitPointers(wt1, { expectedRepoRoot: repoA }).ok).toBe(true)
  })

  it("performs O(1) .discarded rename teardown, background reaping, post-move TOCTOU rollback, EXDEV fallback & stale GC", async () => {
    const repoDir = makeTempGitRepo("psionic-re06-o1-")
    const wtBaseDir = makeTempDir("psionic-re06-wtbase-")
    const ctx = { cwd: repoDir, sessionId: "sess-re06-wt", agentId: "main" }

    // Seed stale `.discarded/old-1` and `.discarded-old-2` directories (+1 fresh directory that must NOT be reaped)
    const discardSub = path.join(wtBaseDir, ".discarded")
    fs.mkdirSync(discardSub, { recursive: true })
    const staleSubEntry = path.join(discardSub, "old-wt-1000-deadbeef")
    const staleSiblingEntry = path.join(wtBaseDir, ".discarded-old-sibling-1000-cafe")
    const freshSubEntry = path.join(discardSub, "fresh-wt-9999-keep")
    for (const d of [staleSubEntry, staleSiblingEntry, freshSubEntry]) {
      fs.mkdirSync(d, { recursive: true })
      fs.writeFileSync(path.join(d, "marker.txt"), "data\n", "utf8")
    }
    const twoMinutesAgoSec = (Date.now() - 120_000) / 1000
    fs.utimesSync(staleSubEntry, twoMinutesAgoSec, twoMinutesAgoSec)
    fs.utimesSync(staleSiblingEntry, twoMinutesAgoSec, twoMinutesAgoSec)

    const reapedCapture: Array<string> = []
    const staleFound = reapStaleDiscardedWorktrees(wtBaseDir, {
      maxAgeMs: 60_000,
      spawnBackgroundReaperImpl: (paths) => reapedCapture.push(...paths)
    })
    expect(staleFound).toContain(staleSubEntry)
    expect(staleFound).toContain(staleSiblingEntry)
    expect(staleFound).not.toContain(freshSubEntry)
    expect(reapedCapture).toEqual(staleFound)

    // 1. E2E `enter_worktree` -> populate nested ignored cache dir -> `exit_worktree` O(1) remove + real detached reaper
    fs.writeFileSync(path.join(repoDir, ".gitignore"), "node_modules/\n", "utf8")
    execFileSync("git", ["add", ".gitignore"], { cwd: repoDir })
    execFileSync("git", ["commit", "-q", "-m", "ignore node_modules"], { cwd: repoDir })

    const { tools } = createWorktreeTools({
      initialCwd: repoDir,
      worktreesBaseDir: wtBaseDir
    })
    const enterTool = tools.find((t) => t.name === ENTER_WORKTREE_TOOL_NAME)!
    const exitTool = tools.find((t) => t.name === EXIT_WORKTREE_TOOL_NAME)!

    const entered = await Effect.runPromise(
      enterTool.executeRaw(JSON.stringify({ name: "fast-teardown" }), ctx)
    )
    expect(entered.ok).toBe(true)
    const wtPath = (JSON.parse(entered.content) as { readonly worktreePath: string }).worktreePath
    const nmPkgDir = path.join(wtPath, "node_modules", "pkg-a")
    fs.mkdirSync(nmPkgDir, { recursive: true })
    fs.writeFileSync(path.join(nmPkgDir, "index.js"), "module.exports = 1\n", "utf8")

    const exited = await Effect.runPromise(
      exitTool.executeRaw(JSON.stringify({ action: "remove" }), ctx)
    )
    expect(exited.ok).toBe(true)
    expect(fs.existsSync(wtPath)).toBe(false)

    // Git worktree metadata was pruned synchronously so branch is no longer checked out
    const wtList = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: repoDir,
      encoding: "utf8"
    })
    expect(wtList).not.toContain(wtPath)

    // 2. Post-move TOCTOU dirty rollback (`undiscard`): racing writer creates file right before post-move check
    const raceWtPath = path.join(wtBaseDir, "race-wt")
    const baseHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf8"
    }).trim()
    execFileSync("git", ["worktree", "add", "-b", "race-branch", raceWtPath, "HEAD"], {
      cwd: repoDir
    })

    const raceRes = discardWorktreeFast({
      repoRoot: repoDir,
      worktreePath: raceWtPath,
      baseHead,
      discardChanges: false,
      spawnBackgroundReaperImpl: () => {},
      onAfterRenameBeforeVerify: (discardedPath) => {
        fs.writeFileSync(path.join(discardedPath, "late-unsaved.ts"), "export const x = 1\n", "utf8")
      }
    })
    expect(raceRes.ok).toBe(false)
    if (!raceRes.ok) {
      expect(raceRes.refusedDirty).toBe(true)
      expect(raceRes.rolledBack).toBe(true)
    }
    // Worktree + late unsaved file rolled back atomically to original `raceWtPath`!
    expect(fs.existsSync(path.join(raceWtPath, "late-unsaved.ts"))).toBe(true)

    // 3. Cross-device `EXDEV` rename error falls back cleanly to synchronous removal
    const exdevRes = discardWorktreeFast({
      repoRoot: repoDir,
      worktreePath: raceWtPath,
      baseHead,
      discardChanges: true,
      renameImpl: () => {
        const err = Object.assign(new Error("EXDEV: cross-device link not permitted"), {
          code: "EXDEV"
        })
        throw err
      }
    })
    expect(exdevRes.ok).toBe(true)
    if (exdevRes.ok) {
      expect(exdevRes.method).toBe("sync_fallback")
      expect(exdevRes.removed).toBe(true)
    }
    expect(fs.existsSync(raceWtPath)).toBe(false)
  })

  it("drives end-to-end ChatSession.streamTurn across batched read(paths[]), HTML-entity edit self-healing, FILE_MUTATION_NOTE, net-new LSP diff & O(1) worktrees", async () => {
    const repoDir = makeTempGitRepo("psionic-re06-e2e-")
    const wtBaseDir = makeTempDir("psionic-re06-e2e-wt-")
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true })
    fs.writeFileSync(
      path.join(repoDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          skipLibCheck: true
        }
      }),
      "utf8"
    )
    fs.writeFileSync(
      path.join(repoDir, "src", "limits.ts"),
      [
        "export function clampScore(score: number): number {",
        "  if (score < 0) return 0",
        "  return score",
        "}",
        'export const preExistingErr: number = "legacy-baseline"',
        ""
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(
      path.join(repoDir, "src", "meta.ts"),
      "export const VERSION = '1.0.0'\n",
      "utf8"
    )
    execFileSync("git", ["add", "."], { cwd: repoDir })
    execFileSync("git", ["commit", "-q", "-m", "add ts sources"], { cwd: repoDir })

    const endpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      repoDir,
      undefined,
      {
        permissionMode: "bypassPermissions",
        bare: true,
        worktreesBaseDir: wtBaseDir
      }
    )

    try {
      // Seed pre-edit diagnostic baseline on `src/limits.ts`
      await Effect.runPromise(
        session.getLspBridge().captureDiagnosticBaseline(["src/limits.ts"])
      )

      let round = 0
      const makeSse = (payload: unknown): Response =>
        new Response(`data: ${JSON.stringify(payload)}\n\ndata: [DONE]\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        })

      const fetchImpl: typeof fetch = async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (!url.endsWith("/chat/completions")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        round += 1
        if (round === 1) {
          return makeSse({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_batch_read",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({
                          paths: ["src/limits.ts", "src/meta.ts"]
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })
        }
        if (round === 2) {
          // XML-escaped oldString & newString shifting `preExistingErr` down by +1 line without adding new errors
          return makeSse({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_healed_edit",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "src/limits.ts",
                          oldString: "  if (score &lt; 0) return 0",
                          newString:
                            "  if (score &lt; 0) return 0\n  if (score &gt; 100 &amp;&amp; Number.isFinite(score)) return 100"
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          })
        }
        return makeSse({
          choices: [{ delta: { content: "All updates applied." }, finish_reason: "stop" }]
        })
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("Clamp upper score to 100", { fetchImpl }))
      )

      const updatedLimits = fs.readFileSync(path.join(repoDir, "src", "limits.ts"), "utf8")
      expect(updatedLimits).toContain(
        "  if (score > 100 && Number.isFinite(score)) return 100"
      )
      expect(updatedLimits).not.toContain("&gt;")
      expect(updatedLimits).not.toContain("&amp;")

      const toolMessages = session.getHistory().filter((m) => m.role === "tool")
      const editToolMsg = toolMessages.find((m) => m.toolCallId === "call_healed_edit")
      expect(editToolMsg).toBeDefined()
      expect(editToolMsg?.content).toContain(
        "<system>Change applied; no need to re-read this file to verify.</system>"
      )
      // Pre-existing TS2322 merely shifted from line 5 to line 6 -> zero false-alarm `<lsp_diagnostics>`!
      expect(editToolMsg?.content).not.toContain("<lsp_diagnostics")
    } finally {
      session.disposeLsp()
    }
  })

  // --- Tear Property-Based Tests (`@anomaly/tear/pbt/vitest`) ---

  const diagGen = gen
    .record({
      file: gen.constantFrom("src/a.ts", "src/b.ts"),
      line: gen.int({ min: 1, max: 60 }),
      col: gen.int({ min: 1, max: 20 }),
      severity: gen.constantFrom("error" as const, "warning" as const),
      code: gen.constantFrom("TS2322", "TS2345", "TS6133"),
      message: gen.constantFrom(
        "Type 'string' is not assignable to type 'number'.",
        "Argument of type 'null' is not assignable.",
        "'unused' is declared but its value is never read."
      )
    })
    .map((d): LspDiagnosticItem => d)

  propTest(
    "diffNetNewDiagnostics satisfies conservation laws, line-shift invariance, and 100% net-new recall",
    property(
      gen.array(diagGen, { minLength: 0, maxLength: 8 }),
      gen.array(diagGen, { minLength: 0, maxLength: 6 }),
      gen.int({ min: -5, max: 15 }),
      (before, extraNew, lineShift, cx) => {
        // 1. Pure line shift of `before` introduces 0 net-new diagnostics
        const shiftedBefore = before.map((d) => ({
          ...d,
          line: Math.max(1, d.line + lineShift)
        }))
        const shiftDiff = diffNetNewDiagnostics(before, shiftedBefore)
        expect(shiftDiff.netNew).toHaveLength(0)
        expect(shiftDiff.resolved).toHaveLength(0)
        expect(shiftDiff.preExisting).toHaveLength(before.length)

        // 2. Adding `extraNew` on top of `shiftedBefore` preserves exact multiset conservation
        const combinedAfter = [...shiftedBefore, ...extraNew]
        const fullDiff = diffNetNewDiagnostics(before, combinedAfter)
        cx.collect(extraNew.length === 0 ? "no-new" : "with-new")

        expect(fullDiff.netNew.length + fullDiff.preExisting.length).toBe(combinedAfter.length)
        expect(fullDiff.preExisting.length + fullDiff.resolved.length).toBe(before.length)
        expect(fullDiff.netNew).toHaveLength(extraNew.length)
        expect(fullDiff.netNewErrors.length + fullDiff.netNewWarnings.length).toBe(
          fullDiff.netNew.length
        )

        for (const d of before) {
          expect(computeDiagnosticFingerprint(d).length).toBeGreaterThan(0)
        }
      }
    )
  )
})
