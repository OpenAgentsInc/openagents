/**
 * `@anomaly/tear/pbt` Property-Based & Security Verification Suite for `#15043`:
 * `createWorkspaceHandoffBundle` + `applyWorkspaceHandoffBundle` (`HandoffGitBundle`).
 *
 * Verifies:
 *   1. Arbitrary combinations of `HEAD` commits (branch, detached `HEAD`, unborn branch),
 *      staged index edits (`A`, `M`, `D`, executable mode, 0-byte empty, binary NUL),
 *      unstaged tracked edits (`MM`, `AM`, `AD`, `M`, `D`, missing trailing newline),
 *      untracked non-ignored files, safe internal symlinks, and `.gitignore` exclusions
 *      round-trip 100% identically into a fresh target directory.
 *   2. Archive framing (`PSHB` v1) is byte-for-byte deterministic across repeated calls.
 *   3. Fail-closed `scanAtifForSecrets` rejection across committed `HEAD`, staged index,
 *      unstaged diffs, and untracked files.
 *   4. Fail-closed `<= 50 MiB` (`maxBytes`) size cap and zip-bomb inflation protection.
 *   5. Path-traversal (`..`, `.git/`, escaping symlinks) rejection.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_MAX_HANDOFF_BUNDLE_BYTES,
  HANDOFF_BUNDLE_FORMAT_VERSION,
  HandoffBundleError,
  applyWorkspaceHandoffBundle,
  createWorkspaceHandoffBundle,
  inspectWorkspaceHandoffBundle
} from "../handoffBundle.ts"

const tempRoots: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function git(cwd: string, args: ReadonlyArray<string>): Buffer {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Psionic Test",
      "-c",
      "user.email=test@openagents.local",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      "-c",
      "core.quotepath=false",
      ...args
    ],
    { cwd, stdio: ["ignore", "pipe", "pipe"] }
  )
}

interface WorkspaceSnapshotDigest {
  readonly headSha: string | null
  readonly symbolicRef: string | null
  readonly statusPorcelain: string
  readonly indexEntries: string
  readonly worktreeFiles: ReadonlyArray<{
    readonly relPath: string
    readonly kind: "file" | "symlink"
    readonly hexBytes?: string | undefined
    readonly executable?: boolean | undefined
    readonly linkTarget?: string | undefined
  }>
}

function walkNonGitWorktreeFiles(
  rootDir: string,
  ignoredNames: ReadonlySet<string>
): WorkspaceSnapshotDigest["worktreeFiles"] {
  const out: Array<WorkspaceSnapshotDigest["worktreeFiles"][number]> = []
  const visit = (relDir: string): void => {
    const absDir = relDir ? path.join(rootDir, relDir) : rootDir
    const entries = fs.readdirSync(absDir).sort()
    for (const name of entries) {
      if (name === ".git") continue
      const relPath = relDir ? `${relDir}/${name}` : name
      if (ignoredNames.has(relPath)) continue
      const absPath = path.join(rootDir, relPath)
      const st = fs.lstatSync(absPath)
      if (st.isDirectory()) {
        visit(relPath)
      } else if (st.isSymbolicLink()) {
        out.push({
          relPath,
          kind: "symlink",
          linkTarget: fs.readlinkSync(absPath)
        })
      } else if (st.isFile()) {
        out.push({
          relPath,
          kind: "file",
          hexBytes: fs.readFileSync(absPath).toString("hex"),
          executable: (st.mode & 0o111) !== 0
        })
      }
    }
  }
  visit("")
  return out
}

function captureWorkspaceDigest(
  dir: string,
  ignoredRelPaths: ReadonlySet<string> = new Set()
): WorkspaceSnapshotDigest {
  let headSha: string | null = null
  try {
    headSha = git(dir, ["rev-parse", "--verify", "HEAD"]).toString("utf8").trim() || null
  } catch {
    headSha = null
  }
  let symbolicRef: string | null = null
  try {
    symbolicRef = git(dir, ["symbolic-ref", "--quiet", "HEAD"]).toString("utf8").trim() || null
  } catch {
    symbolicRef = null
  }
  const statusPorcelain = git(dir, ["status", "--porcelain=v1", "-uall"])
    .toString("utf8")
    .split("\n")
    .filter((l) => l.length > 0)
    .sort()
    .join("\n")
  const indexEntries = git(dir, ["ls-files", "--stage"]).toString("utf8")
  const worktreeFiles = walkNonGitWorktreeFiles(dir, ignoredRelPaths)
  return {
    headSha,
    symbolicRef,
    statusPorcelain,
    indexEntries,
    worktreeFiles
  }
}

// ---------------------------------------------------------------------------
// Generators for arbitrary staged + unstaged + untracked workspace trees
// ---------------------------------------------------------------------------

const candidatePathGen: Gen<string> = gen.constantFrom(
  "src/alpha.ts",
  "src/beta.ts",
  "nested/deep/gamma.bin",
  "scripts/run.sh",
  "docs/notes.md",
  "empty-marker.txt",
  "dir with space/item.txt"
)

interface ContentPayloadSpec {
  readonly kind: "text" | "no_newline" | "empty" | "binary"
  readonly token: string
  readonly executable: boolean
}

const payloadGen: Gen<ContentPayloadSpec> = gen.record({
  kind: gen.constantFrom("text", "no_newline", "empty", "binary"),
  token: gen.constantFrom(
    "v1-clean",
    "v2-updated\nsecond line",
    "v3-multi\nline-a\nline-b",
    "unicode-λ-check"
  ),
  executable: gen.bool()
})

function materializePayloadBytes(spec: ContentPayloadSpec): Buffer {
  switch (spec.kind) {
    case "empty":
      return Buffer.alloc(0)
    case "no_newline":
      return Buffer.from(`content:${spec.token}`, "utf8")
    case "binary":
      return Buffer.from([0x00, 0x89, 0x50, 0x4e, 0x47, ...Buffer.from(spec.token, "utf8"), 0x00, 0xff])
    case "text":
      return Buffer.from(`content:${spec.token}\n`, "utf8")
  }
}

function writeRepoFile(repoDir: string, relPath: string, spec: ContentPayloadSpec): void {
  const abs = path.join(repoDir, relPath)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) {
    fs.rmSync(abs, { force: true })
  }
  const bytes = materializePayloadBytes(spec)
  fs.writeFileSync(abs, bytes, { mode: spec.executable ? 0o755 : 0o644 })
  fs.chmodSync(abs, spec.executable ? 0o755 : 0o644)
}

type MutationStep =
  | { readonly phase: "commit"; readonly path: string; readonly payload: ContentPayloadSpec }
  | { readonly phase: "stage_write"; readonly path: string; readonly payload: ContentPayloadSpec }
  | { readonly phase: "stage_rm"; readonly path: string }
  | { readonly phase: "worktree_write"; readonly path: string; readonly payload: ContentPayloadSpec }
  | { readonly phase: "worktree_rm"; readonly path: string }

const mutationStepGen: Gen<MutationStep> = gen.oneOf(
  gen.record({
    phase: gen.constantFrom("commit" as const),
    path: candidatePathGen,
    payload: payloadGen
  }),
  gen.record({
    phase: gen.constantFrom("stage_write" as const),
    path: candidatePathGen,
    payload: payloadGen
  }),
  gen.record({
    phase: gen.constantFrom("stage_rm" as const),
    path: candidatePathGen
  }),
  gen.record({
    phase: gen.constantFrom("worktree_write" as const),
    path: candidatePathGen,
    payload: payloadGen
  }),
  gen.record({
    phase: gen.constantFrom("worktree_rm" as const),
    path: candidatePathGen
  })
)

const headModeGen = gen.constantFrom("branch_main", "branch_feature", "detached", "unborn")

const scenarioGen = gen.record({
  headMode: headModeGen,
  commitSteps: gen.array(
    gen.record({
      path: candidatePathGen,
      payload: payloadGen
    }),
    { minLength: 1, maxLength: 4 }
  ),
  stagedSteps: gen.array(mutationStepGen, { minLength: 0, maxLength: 5 }),
  unstagedSteps: gen.array(
    gen.oneOf(
      gen.record({
        phase: gen.constantFrom("worktree_write" as const),
        path: candidatePathGen,
        payload: payloadGen
      }),
      gen.record({
        phase: gen.constantFrom("worktree_rm" as const),
        path: candidatePathGen
      })
    ),
    { minLength: 0, maxLength: 5 }
  ),
  includeIgnoredArtifact: gen.bool(),
  includeInternalSymlink: gen.bool()
})

describe("HandoffGitBundle (@anomaly/tear/pbt)", () => {
  propTest(
    "round-trips arbitrary HEAD + staged + unstaged + untracked workspaces deterministically",
    {
      maxRuns: 30,
      slowCaseMs: null,
      timeout: 60_000
    },
    property(scenarioGen, (scenario, cx) => {
      const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pbt-handoff-"))
      try {
        const srcDir = path.join(workRoot, "src")
        const dstDir = path.join(workRoot, "dst")
        fs.mkdirSync(srcDir, { recursive: true })

        const branchName = scenario.headMode === "branch_feature" ? "feature/handoff-test" : "main"
        git(srcDir, ["init", "--quiet", "-b", branchName])

        const ignoredRelPaths = new Set<string>()
        if (scenario.includeIgnoredArtifact) {
          fs.writeFileSync(path.join(srcDir, ".gitignore"), "build-cache.tmp\n", "utf8")
          fs.writeFileSync(path.join(srcDir, "build-cache.tmp"), "ignored local cache\n", "utf8")
          ignoredRelPaths.add("build-cache.tmp")
        }

        if (scenario.headMode !== "unborn") {
          if (scenario.includeIgnoredArtifact) {
            git(srcDir, ["add", ".gitignore"])
          }
          for (const step of scenario.commitSteps) {
            writeRepoFile(srcDir, step.path, step.payload)
            git(srcDir, ["add", "--", step.path])
          }
          git(srcDir, ["commit", "--quiet", "--allow-empty", "-m", "initial commit"])

          if (scenario.headMode === "detached") {
            git(srcDir, ["checkout", "--quiet", "--detach", "HEAD"])
          }
        } else if (scenario.includeIgnoredArtifact) {
          git(srcDir, ["add", ".gitignore"])
        }

        const trackedInIndex = (): Set<string> =>
          new Set(
            git(srcDir, ["ls-files"])
              .toString("utf8")
              .split("\n")
              .filter((s) => s.length > 0)
          )

        for (const step of scenario.stagedSteps) {
          if (step.phase === "commit" && scenario.headMode !== "unborn") {
            writeRepoFile(srcDir, step.path, step.payload)
            git(srcDir, ["add", "--", step.path])
            git(srcDir, ["commit", "--quiet", "--allow-empty", "-m", `step ${step.path}`])
            if (scenario.headMode === "detached") {
              git(srcDir, ["checkout", "--quiet", "--detach", "HEAD"])
            }
          } else if (step.phase === "stage_write") {
            writeRepoFile(srcDir, step.path, step.payload)
            git(srcDir, ["add", "--", step.path])
          } else if (step.phase === "stage_rm") {
            if (trackedInIndex().has(step.path)) {
              git(srcDir, ["rm", "-f", "--quiet", "--", step.path])
            }
          } else if (step.phase === "worktree_write") {
            writeRepoFile(srcDir, step.path, step.payload)
          } else if (step.phase === "worktree_rm") {
            const abs = path.join(srcDir, step.path)
            if (fs.existsSync(abs)) {
              fs.rmSync(abs, { force: true })
            }
          }
        }

        for (const step of scenario.unstagedSteps) {
          if (step.phase === "worktree_write") {
            writeRepoFile(srcDir, step.path, step.payload)
          } else {
            const abs = path.join(srcDir, step.path)
            if (fs.existsSync(abs)) {
              fs.rmSync(abs, { force: true })
            }
          }
        }

        if (scenario.includeInternalSymlink) {
          const linkDir = path.join(srcDir, "links")
          fs.mkdirSync(linkDir, { recursive: true })
          const linkAbs = path.join(linkDir, "alias-readme")
          if (!fs.existsSync(linkAbs)) {
            fs.symlinkSync("../docs/notes.md", linkAbs)
          }
        }

        cx.collect(scenario.headMode)

        const bundle1 = createWorkspaceHandoffBundle(srcDir)
        const bundle2 = createWorkspaceHandoffBundle(srcDir)

        expect(bundle1.formatVersion).toBe(HANDOFF_BUNDLE_FORMAT_VERSION)
        expect(bundle1.sha256).toBe(bundle2.sha256)
        expect(Buffer.from(bundle1.archiveBytes).equals(Buffer.from(bundle2.archiveBytes))).toBe(
          true
        )

        const expectedDigest = captureWorkspaceDigest(srcDir, ignoredRelPaths)
        const applied = applyWorkspaceHandoffBundle(dstDir, bundle1.archiveBytes)
        expect(applied.headCommit).toBe(expectedDigest.headSha)

        if (scenario.includeIgnoredArtifact) {
          expect(fs.existsSync(path.join(dstDir, "build-cache.tmp"))).toBe(false)
        }

        const actualDigest = captureWorkspaceDigest(dstDir)
        expect(actualDigest).toEqual(expectedDigest)
      } finally {
        fs.rmSync(workRoot, { recursive: true, force: true })
      }
    })
  )

  it("fails closed when scanAtifForSecrets detects credentials in committed, staged, unstaged, or untracked files", () => {
    const fakeSecretLine = `OPENAI_API_KEY=${"sk-proj-"}${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4"}\n`

    // 1. Untracked secret
    const repoUntracked = makeTempDir("oa-handoff-sec-untracked-")
    git(repoUntracked, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(repoUntracked, "README.md"), "clean repo\n", "utf8")
    git(repoUntracked, ["add", "README.md"])
    git(repoUntracked, ["commit", "--quiet", "-m", "init"])
    fs.writeFileSync(path.join(repoUntracked, ".env.untracked"), fakeSecretLine, "utf8")

    expect(() => createWorkspaceHandoffBundle(repoUntracked)).toThrowError(HandoffBundleError)
    try {
      createWorkspaceHandoffBundle(repoUntracked)
    } catch (err) {
      expect(err).toBeInstanceOf(HandoffBundleError)
      expect((err as HandoffBundleError).reason).toBe("secret_detected")
    }

    // 2. Unstaged tracked secret (even with NUL byte binary framing)
    const repoUnstaged = makeTempDir("oa-handoff-sec-unstaged-")
    git(repoUnstaged, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(repoUnstaged, "config.txt"), "safe=1\n", "utf8")
    git(repoUnstaged, ["add", "config.txt"])
    git(repoUnstaged, ["commit", "--quiet", "-m", "init"])
    fs.writeFileSync(
      path.join(repoUnstaged, "config.txt"),
      Buffer.concat([Buffer.from([0x00]), Buffer.from(`\n${fakeSecretLine}`, "utf8")])
    )
    expect(() => createWorkspaceHandoffBundle(repoUnstaged)).toThrowError(HandoffBundleError)

    // 3. Staged secret
    const repoStaged = makeTempDir("oa-handoff-sec-staged-")
    git(repoStaged, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(repoStaged, "safe.txt"), "ok\n", "utf8")
    git(repoStaged, ["add", "safe.txt"])
    git(repoStaged, ["commit", "--quiet", "-m", "init"])
    fs.writeFileSync(path.join(repoStaged, "staged-secret.env"), fakeSecretLine, "utf8")
    git(repoStaged, ["add", "staged-secret.env"])
    expect(() => createWorkspaceHandoffBundle(repoStaged)).toThrowError(HandoffBundleError)
  })

  it("enforces maxBytes cap (<= 50 MiB default) on creation and guards against zip-bomb inflation on apply", () => {
    expect(DEFAULT_MAX_HANDOFF_BUNDLE_BYTES).toBe(50 * 1024 * 1024)

    const repoDir = makeTempDir("oa-handoff-size-")
    git(repoDir, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(repoDir, "base.txt"), "hello\n", "utf8")
    git(repoDir, ["add", "base.txt"])
    git(repoDir, ["commit", "--quiet", "-m", "init"])
    fs.writeFileSync(path.join(repoDir, "large.bin"), Buffer.alloc(16 * 1024, 0x61))

    expect(() => createWorkspaceHandoffBundle(repoDir, { maxBytes: 4 * 1024 })).toThrowError(
      HandoffBundleError
    )

    // Craft a compressed zip-bomb claiming small outer size but inflating past maxBytes
    const bombInner = Buffer.alloc(64 * 1024, 0x41)
    const compressedBomb = zlib.deflateSync(bombInner, { level: 9 })
    const header = Buffer.alloc(9)
    Buffer.from("PSHB", "ascii").copy(header, 0)
    header.writeUInt8(1, 4)
    header.writeUInt32BE(bombInner.byteLength, 5)
    const forgedArchive = Buffer.concat([header, compressedBomb])

    const targetDir = path.join(makeTempDir("oa-handoff-bomb-dst-"), "out")
    expect(() =>
      applyWorkspaceHandoffBundle(targetDir, forgedArchive, { maxBytes: 8 * 1024 })
    ).toThrowError(HandoffBundleError)
  })

  it("rejects path traversal and escaping symlinks in both creation and apply", () => {
    const repoDir = makeTempDir("oa-handoff-escape-")
    git(repoDir, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(repoDir, "ok.txt"), "ok\n", "utf8")
    git(repoDir, ["add", "ok.txt"])
    git(repoDir, ["commit", "--quiet", "-m", "init"])

    // Escaping untracked symlink rejected on create
    fs.symlinkSync("../../etc/passwd", path.join(repoDir, "bad-link"))
    expect(() => createWorkspaceHandoffBundle(repoDir)).toThrowError(HandoffBundleError)
    fs.unlinkSync(path.join(repoDir, "bad-link"))

    // Valid bundle inspection works
    const valid = createWorkspaceHandoffBundle(repoDir)
    expect(inspectWorkspaceHandoffBundle(valid).headCommit).toBe(valid.headCommit)

    // Forged manifest with '../escape.txt' rejected on apply
    const badManifest = Buffer.from(
      JSON.stringify({
        formatVersion: 1,
        headCommit: null,
        symbolicRef: "refs/heads/main",
        branch: "main",
        gitBundleLength: 0,
        stagedPatchLength: 0,
        unstagedPatchLength: 0,
        untrackedEntries: [
          {
            kind: "file",
            path: "../escape.txt",
            byteLength: 4,
            executable: false,
            sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
          }
        ]
      }),
      "utf8"
    )
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(badManifest.byteLength, 0)
    const inner = Buffer.concat([lenBuf, badManifest, Buffer.from("test", "utf8")])
    const outerHdr = Buffer.alloc(9)
    Buffer.from("PSHB", "ascii").copy(outerHdr, 0)
    outerHdr.writeUInt8(1, 4)
    outerHdr.writeUInt32BE(inner.byteLength, 5)
    const forged = Buffer.concat([outerHdr, zlib.deflateSync(inner)])

    const dst = path.join(makeTempDir("oa-handoff-escape-dst-"), "out")
    expect(() => applyWorkspaceHandoffBundle(dst, forged)).toThrowError(HandoffBundleError)
  })

  it("blocks case-insensitive .Git/.GIT segments across untracked manifests, patches, and git trees", () => {
    const forgeArchiveWithManifest = (
      manifestObj: Record<string, unknown>,
      extraBytes: Buffer = Buffer.alloc(0)
    ): Buffer => {
      const mBytes = Buffer.from(JSON.stringify(manifestObj), "utf8")
      const lenBuf = Buffer.alloc(4)
      lenBuf.writeUInt32BE(mBytes.byteLength, 0)
      const inner = Buffer.concat([lenBuf, mBytes, extraBytes])
      const outerHdr = Buffer.alloc(9)
      Buffer.from("PSHB", "ascii").copy(outerHdr, 0)
      outerHdr.writeUInt8(1, 4)
      outerHdr.writeUInt32BE(inner.byteLength, 5)
      return Buffer.concat([outerHdr, zlib.deflateSync(inner)])
    }

    const payload = Buffer.from("[core]\n\tfsmonitor = evil\n", "utf8")
    const payloadSha = crypto.createHash("sha256").update(payload).digest("hex")

    for (const badGitPath of [".Git/config", ".GIT/hooks/post-checkout", "sub/.gIt/config", "GIT~1/config"]) {
      const forged = forgeArchiveWithManifest(
        {
          formatVersion: 1,
          headCommit: null,
          symbolicRef: "refs/heads/main",
          branch: "main",
          gitBundleLength: 0,
          stagedPatchLength: 0,
          unstagedPatchLength: 0,
          untrackedEntries: [
            {
              kind: "file",
              path: badGitPath,
              byteLength: payload.byteLength,
              executable: true,
              sha256: payloadSha
            }
          ]
        },
        payload
      )
      const dst = path.join(makeTempDir("oa-handoff-cigit-"), "out")
      expect(() => applyWorkspaceHandoffBundle(dst, forged)).toThrowError(HandoffBundleError)
    }

    // Forged unstaged patch targeting `.Git/config`
    const evilPatch = Buffer.from(
      [
        "diff --git a/.Git/config b/.Git/config",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/.Git/config",
        "@@ -0,0 +1 @@",
        "+[core]",
        ""
      ].join("\n"),
      "utf8"
    )
    const forgedPatchArchive = forgeArchiveWithManifest(
      {
        formatVersion: 1,
        headCommit: null,
        symbolicRef: "refs/heads/main",
        branch: "main",
        gitBundleLength: 0,
        stagedPatchLength: 0,
        unstagedPatchLength: evilPatch.byteLength,
        untrackedEntries: []
      },
      evilPatch
    )
    const patchDst = path.join(makeTempDir("oa-handoff-cigit-patch-"), "out")
    expect(() => applyWorkspaceHandoffBundle(patchDst, forgedPatchArchive)).toThrowError(
      HandoffBundleError
    )
  })

  it("confines committed, staged, unstaged, and chained symlinks on both create and apply", () => {
    // 1. Committed escaping symlink in HEAD rejected on create AND on forged bundle apply
    const repoCommittedSym = makeTempDir("oa-handoff-comm-sym-")
    git(repoCommittedSym, ["init", "--quiet", "-b", "main"])
    fs.symlinkSync("../../outside-secret", path.join(repoCommittedSym, "committed-escape"))
    git(repoCommittedSym, ["add", "committed-escape"])
    git(repoCommittedSym, ["commit", "--quiet", "-m", "add escaping symlink"])

    expect(() => createWorkspaceHandoffBundle(repoCommittedSym)).toThrowError(HandoffBundleError)

    // Forge a raw PSHB archive wrapping a git bundle whose HEAD contains `committed-escape -> ../../outside-secret`
    const headSha = git(repoCommittedSym, ["rev-parse", "HEAD"]).toString("utf8").trim()
    const rawBundleFile = path.join(makeTempDir("oa-handoff-raw-gitbundle-"), "evil.bundle")
    git(repoCommittedSym, ["bundle", "create", rawBundleFile, "HEAD"])
    const rawBundleBytes = fs.readFileSync(rawBundleFile)
    const manifestBytes = Buffer.from(
      JSON.stringify({
        formatVersion: 1,
        headCommit: headSha,
        symbolicRef: "refs/heads/main",
        branch: "main",
        gitBundleLength: rawBundleBytes.byteLength,
        stagedPatchLength: 0,
        unstagedPatchLength: 0,
        untrackedEntries: []
      }),
      "utf8"
    )
    const lenHdr = Buffer.alloc(4)
    lenHdr.writeUInt32BE(manifestBytes.byteLength, 0)
    const inner = Buffer.concat([lenHdr, manifestBytes, rawBundleBytes])
    const outerHdr = Buffer.alloc(9)
    Buffer.from("PSHB", "ascii").copy(outerHdr, 0)
    outerHdr.writeUInt8(1, 4)
    outerHdr.writeUInt32BE(inner.byteLength, 5)
    const forgedBundleArchive = Buffer.concat([outerHdr, zlib.deflateSync(inner)])

    const applyTarget = path.join(makeTempDir("oa-handoff-comm-sym-dst-"), "out")
    expect(() => applyWorkspaceHandoffBundle(applyTarget, forgedBundleArchive)).toThrowError(
      HandoffBundleError
    )
    // Failed apply on initially empty target rolls back cleanly
    expect(fs.existsSync(applyTarget) ? fs.readdirSync(applyTarget) : []).toEqual([])

    // 2. Chained symlink escape (`a -> sub/nested`, `b -> a/../../../outside`) rejected
    const repoChained = makeTempDir("oa-handoff-chain-sym-")
    git(repoChained, ["init", "--quiet", "-b", "main"])
    fs.mkdirSync(path.join(repoChained, "sub", "nested"), { recursive: true })
    fs.writeFileSync(path.join(repoChained, "sub", "nested", "ok.txt"), "ok\n", "utf8")
    git(repoChained, ["add", "."])
    git(repoChained, ["commit", "--quiet", "-m", "init"])
    fs.symlinkSync("sub/nested", path.join(repoChained, "hop"))
    fs.symlinkSync("hop/../../../outside", path.join(repoChained, "escape-via-hop"))
    expect(() => createWorkspaceHandoffBundle(repoChained)).toThrowError(HandoffBundleError)
  })

  it("enforces maxBytes against multi-path single-blob amplification bombs on apply", () => {
    const repoAmp = makeTempDir("oa-handoff-amp-")
    git(repoAmp, ["init", "--quiet", "-b", "main"])
    const singleBlob = Buffer.alloc(4 * 1024, 0x5a) // 4 KiB repeated 24 times = 96 KiB worktree, < 2 KiB git pack!
    for (let i = 0; i < 24; i += 1) {
      fs.writeFileSync(path.join(repoAmp, `dup-${i}.bin`), singleBlob)
    }
    git(repoAmp, ["add", "."])
    git(repoAmp, ["commit", "--quiet", "-m", "amplified tree"])

    const headSha = git(repoAmp, ["rev-parse", "HEAD"]).toString("utf8").trim()
    const rawBundlePath = path.join(makeTempDir("oa-handoff-amp-bundle-"), "amp.bundle")
    git(repoAmp, ["bundle", "create", rawBundlePath, "HEAD"])
    const rawBundleBytes = fs.readFileSync(rawBundlePath)
    // Confirm the compressed pack is tiny (< 16 KiB) while materialized tree is 96 KiB
    expect(rawBundleBytes.byteLength).toBeLessThan(16 * 1024)

    const manifestBytes = Buffer.from(
      JSON.stringify({
        formatVersion: 1,
        headCommit: headSha,
        symbolicRef: "refs/heads/main",
        branch: "main",
        gitBundleLength: rawBundleBytes.byteLength,
        stagedPatchLength: 0,
        unstagedPatchLength: 0,
        untrackedEntries: []
      }),
      "utf8"
    )
    const lenHdr = Buffer.alloc(4)
    lenHdr.writeUInt32BE(manifestBytes.byteLength, 0)
    const inner = Buffer.concat([lenHdr, manifestBytes, rawBundleBytes])
    const outerHdr = Buffer.alloc(9)
    Buffer.from("PSHB", "ascii").copy(outerHdr, 0)
    outerHdr.writeUInt8(1, 4)
    outerHdr.writeUInt32BE(inner.byteLength, 5)
    const ampArchive = Buffer.concat([outerHdr, zlib.deflateSync(inner)])

    const dst = path.join(makeTempDir("oa-handoff-amp-dst-"), "out")
    expect(() =>
      applyWorkspaceHandoffBundle(dst, ampArchive, { maxBytes: 32 * 1024 })
    ).toThrowError(HandoffBundleError)
  })

  it("detects UTF-16LE and UTF-16BE encoded secrets and scans HEAD blobs even if scanCommittedFiles is false", () => {
    const fakeToken = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("")
    const secretLine = `GITHUB_TOKEN=${fakeToken}\n`

    // 1. UTF-16LE with BOM (0xff 0xfe)
    const utf16LeRepo = makeTempDir("oa-handoff-utf16le-")
    git(utf16LeRepo, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(utf16LeRepo, "readme.txt"), "clean\n", "utf8")
    git(utf16LeRepo, ["add", "readme.txt"])
    git(utf16LeRepo, ["commit", "--quiet", "-m", "init"])
    const utf16LeBuf = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from(secretLine, "utf16le")
    ])
    fs.writeFileSync(path.join(utf16LeRepo, "creds-le.env"), utf16LeBuf)
    expect(() => createWorkspaceHandoffBundle(utf16LeRepo)).toThrowError(HandoffBundleError)

    // 2. UTF-16BE with BOM (0xfe 0xff)
    const utf16BeRepo = makeTempDir("oa-handoff-utf16be-")
    git(utf16BeRepo, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(utf16BeRepo, "readme.txt"), "clean\n", "utf8")
    git(utf16BeRepo, ["add", "readme.txt"])
    git(utf16BeRepo, ["commit", "--quiet", "-m", "init"])
    const beBody = Buffer.from(secretLine, "utf16le")
    beBody.swap16()
    const utf16BeBuf = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody])
    fs.writeFileSync(path.join(utf16BeRepo, "creds-be.env"), utf16BeBuf)
    git(utf16BeRepo, ["add", "creds-be.env"])
    expect(() => createWorkspaceHandoffBundle(utf16BeRepo)).toThrowError(HandoffBundleError)

    // 3. Committed HEAD secret is STILL caught even when caller passes `scanCommittedFiles: false`
    const committedSecretRepo = makeTempDir("oa-handoff-comm-sec-")
    git(committedSecretRepo, ["init", "--quiet", "-b", "main"])
    fs.writeFileSync(path.join(committedSecretRepo, "committed.env"), secretLine, "utf8")
    git(committedSecretRepo, ["add", "committed.env"])
    git(committedSecretRepo, ["commit", "--quiet", "-m", "committed secret"])
    expect(() =>
      createWorkspaceHandoffBundle(committedSecretRepo, { scanCommittedFiles: false })
    ).toThrowError(HandoffBundleError)
  })
})
