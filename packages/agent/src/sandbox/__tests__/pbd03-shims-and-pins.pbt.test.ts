import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { afterAll, beforeAll, describe, expect } from "vitest"
import {
  BinaryPinDriftError,
  clearBinaryPinsMemoryCacheForTests,
  verifyOrPinHostBinarySync
} from "../binaryPins.ts"
import {
  buildGitShimScript,
  buildRmShimScript,
  resolveGitLayoutForSandbox
} from "../hostShellSandbox.ts"

describe("PBD-03 (@anomaly/tear/pbt) — post-expansion shims & TOFU binary pins invariants", () => {
  let rootTmp = ""
  let wsRoot = ""
  let sessionTmp = ""
  let homeDir = ""
  let shimDir = ""
  let outsideDir = ""
  let mockGitLog = ""
  let gitShimPath = ""
  let rmShimPath = ""

  beforeAll(() => {
    rootTmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pbd03-pbt-")))
    wsRoot = path.join(rootTmp, "ws")
    sessionTmp = path.join(rootTmp, "sess-tmp")
    homeDir = path.join(rootTmp, "home")
    shimDir = path.join(rootTmp, "shims")
    outsideDir = path.join(rootTmp, "outside")
    fs.mkdirSync(path.join(wsRoot, ".git", "hooks"), { recursive: true })
    fs.writeFileSync(path.join(wsRoot, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8")
    fs.mkdirSync(sessionTmp, { recursive: true })
    fs.mkdirSync(path.join(homeDir, ".ssh"), { recursive: true })
    fs.mkdirSync(shimDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    mockGitLog = path.join(sessionTmp, "mock-git-invocations.log")
    const mockRealGit = path.join(rootTmp, "real-git-mock.sh")
    fs.writeFileSync(
      mockRealGit,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${mockGitLog}'\nexit 0\n`,
      { mode: 0o755 }
    )
    fs.chmodSync(mockRealGit, 0o755)

    const mockRealRm = path.join(rootTmp, "real-rm-mock.sh")
    fs.writeFileSync(mockRealRm, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    fs.chmodSync(mockRealRm, 0o755)

    gitShimPath = path.join(shimDir, "git")
    fs.writeFileSync(
      gitShimPath,
      buildGitShimScript({
        realGitPath: mockRealGit,
        untrustedWorkspace: true
      }),
      { mode: 0o555 }
    )
    fs.chmodSync(gitShimPath, 0o555)

    rmShimPath = path.join(shimDir, "rm")
    fs.writeFileSync(
      rmShimPath,
      buildRmShimScript({
        realRmPath: mockRealRm,
        canonicalWorkspaceRoot: wsRoot,
        sessionScopedTmpDir: sessionTmp,
        canonicalHomeDir: homeDir,
        canonicalShimDir: shimDir,
        gitLayout: resolveGitLayoutForSandbox(wsRoot)
      }),
      { mode: 0o555 }
    )
    fs.chmodSync(rmShimPath, 0o555)
    fs.chmodSync(shimDir, 0o500)
  })

  afterAll(() => {
    clearBinaryPinsMemoryCacheForTests()
    if (shimDir && fs.existsSync(shimDir)) {
      fs.chmodSync(shimDir, 0o700)
    }
    if (rootTmp && fs.existsSync(rootTmp)) {
      fs.rmSync(rootTmp, { recursive: true, force: true })
    }
  })

  const rceGitKeys = [
    "core.hooksPath",
    "core.sshCommand",
    "core.fsmonitor",
    "core.gitProxy",
    "core.askPass",
    "core.editor",
    "core.pager",
    "credential.helper",
    "credential.https://example.com.helper",
    "protocol.ext.allow",
    "diff.drv.textconv",
    "diff.drv.external",
    "filter.lfs.clean",
    "filter.lfs.smudge"
  ] as const

  const safeGitKeys = [
    "user.name",
    "user.email",
    "commit.gpgsign",
    "advice.detachedHead",
    "init.defaultBranch",
    "core.autocrlf",
    "protocol.file.allow"
  ] as const

  propTest(
    "git wrapper blocks every case/flag permutation of RCE -c keys while passing safe -c keys",
    property(
      gen.bool(),
      gen.int({ min: 0, max: rceGitKeys.length - 1 }),
      gen.int({ min: 0, max: safeGitKeys.length - 1 }),
      gen.constantFrom("split", "attached", "config-env"),
      gen.bool(),
      (isEvil, evilIdx, safeIdx, flagForm, upperCaseToggle, cx) => {
        const rawKey = isEvil
          ? rceGitKeys[evilIdx % rceGitKeys.length]!
          : safeGitKeys[safeIdx % safeGitKeys.length]!
        const casedKey = upperCaseToggle
          ? rawKey
              .split("")
              .map((ch, idx) => (idx % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase()))
              .join("")
          : rawKey

        cx.collect(isEvil ? `evil:${flagForm}` : `safe:${flagForm}`)

        const args =
          flagForm === "split"
            ? ["-c", `${casedKey}=val`, "status"]
            : flagForm === "attached"
              ? [`-c${casedKey}=val`, "status"]
              : [`--config-env=${casedKey}=TEST_CFG_ENV`, "status"]

        fs.rmSync(mockGitLog, { force: true })
        const res = spawnSync(gitShimPath, args, {
          cwd: wsRoot,
          encoding: "utf8",
          timeout: 5_000,
          env: {
            PATH: `${shimDir}${path.delimiter}/usr/bin${path.delimiter}/bin`,
            HOME: homeDir,
            TEST_CFG_ENV: "val"
          }
        })

        if (isEvil) {
          expect(res.status).toBe(126)
          expect(res.stderr).toContain("[psionic-sandbox:git-shim]")
          expect(fs.existsSync(mockGitLog)).toBe(false)
        } else {
          expect(res.status).toBe(0)
          expect(fs.existsSync(mockGitLog)).toBe(true)
        }
      }
    )
  )

  const segmentGen = gen.constantFrom("dist", "build", "nested", "cache_dir", "..", ".")

  propTest(
    "rm stand-in allows deletions strictly inside workspace/tmp and blocks /, HOME, .git, shimDir, wsRoot, and outside paths",
    property(
      gen.constantFrom("rel_chain", "abs_outside", "abs_home", "dotgit", "root", "shim"),
      gen.array(segmentGen, { minLength: 1, maxLength: 4 }),
      (kind, segs, cx) => {
        let targetOperand: string
        let expectAllowed = false

        if (kind === "root") {
          targetOperand = "/"
        } else if (kind === "abs_home") {
          targetOperand = segs.length % 2 === 0 ? homeDir : path.join(homeDir, ".ssh")
        } else if (kind === "abs_outside") {
          targetOperand = path.join(outsideDir, ...segs.filter((s) => s !== ".."))
        } else if (kind === "dotgit") {
          targetOperand = segs.length % 2 === 0 ? ".git" : ".git/hooks/pre-commit"
        } else if (kind === "shim") {
          targetOperand = path.join(shimDir, "git")
        } else {
          targetOperand = segs.join("/")
          const resolved = path.resolve(wsRoot, targetOperand)
          const strictlyInsideWs =
            resolved !== wsRoot &&
            resolved.startsWith(`${wsRoot}${path.sep}`) &&
            resolved !== path.join(wsRoot, ".git") &&
            !resolved.startsWith(`${path.join(wsRoot, ".git")}${path.sep}`)
          expectAllowed = strictlyInsideWs
        }

        cx.collect(expectAllowed ? "allowed" : `blocked:${kind}`)

        const res = spawnSync(rmShimPath, ["-rf", targetOperand], {
          cwd: wsRoot,
          encoding: "utf8",
          timeout: 5_000,
          env: {
            PATH: `${shimDir}${path.delimiter}/usr/bin${path.delimiter}/bin`,
            HOME: homeDir
          }
        })

        if (expectAllowed) {
          expect(res.status).toBe(0)
        } else {
          expect(res.status).toBe(126)
          expect(res.stderr).toContain("[psionic-sandbox:rm-shim]")
        }
      }
    )
  )

  propTest(
    "binaryPins stat-cache hits without rehashing when unchanged and fails closed on byte mutation or PATH trojan",
    property(
      gen.string({ minLength: 4, maxLength: 32 }),
      gen.constantFrom("unchanged", "touch_same_bytes", "mutate_bytes", "trojan_path"),
      (payload, scenario, cx) => {
        cx.collect(scenario)
        const caseDir = fs.mkdtempSync(path.join(sessionTmp, "pin-case-"))
        try {
          const pinsFile = path.join(caseDir, "binary-pins.json")
          const binA = path.join(caseDir, "bin-a")
          const binB = path.join(caseDir, "bin-b")
          fs.mkdirSync(binA, { recursive: true })
          fs.mkdirSync(binB, { recursive: true })

          const socatA = path.join(binA, "socat")
          const content = `#!/bin/sh\n# ${payload}\nexit 0\n`
          fs.writeFileSync(socatA, content, { mode: 0o755 })
          fs.chmodSync(socatA, 0o755)

          const initial = verifyOrPinHostBinarySync("socat", {
            pinsFilePath: pinsFile,
            pathEnv: binA,
            useStandardFallbacks: false
          })
          expect(initial?.status).toBe("pinned_tofu")

          if (scenario === "unchanged") {
            const cached = verifyOrPinHostBinarySync("socat", {
              pinsFilePath: pinsFile,
              pathEnv: binA,
              useStandardFallbacks: false
            })
            expect(cached?.status).toBe("verified_stat_cache")
            expect(cached?.rehashed).toBe(false)
          } else if (scenario === "touch_same_bytes") {
            const future = new Date(Date.now() + 60_000)
            fs.utimesSync(socatA, future, future)
            const rehashed = verifyOrPinHostBinarySync("socat", {
              pinsFilePath: pinsFile,
              pathEnv: binA,
              useStandardFallbacks: false
            })
            expect(rehashed?.status).toBe("verified_rehashed")
            expect(rehashed?.rehashed).toBe(true)
          } else if (scenario === "mutate_bytes") {
            fs.writeFileSync(socatA, `${content}# mutated\n`, { mode: 0o755 })
            let caught: unknown
            try {
              verifyOrPinHostBinarySync("socat", {
                pinsFilePath: pinsFile,
                pathEnv: binA,
                useStandardFallbacks: false
              })
            } catch (e) {
              caught = e
            }
            expect(caught).toBeInstanceOf(BinaryPinDriftError)
            expect((caught as BinaryPinDriftError).reason).toBe("sha256_mismatch")
          } else {
            // Even when bytes match identically at a spoofed location on $PATH, realpath_mismatch must fail closed!
            const trojanSocat = path.join(binB, "socat")
            fs.writeFileSync(trojanSocat, content, { mode: 0o755 })
            fs.chmodSync(trojanSocat, 0o755)
            let caught: unknown
            try {
              verifyOrPinHostBinarySync("socat", {
                pinsFilePath: pinsFile,
                pathEnv: `${binB}${path.delimiter}${binA}`,
                useStandardFallbacks: false
              })
            } catch (e) {
              caught = e
            }
            expect(caught).toBeInstanceOf(BinaryPinDriftError)
            expect((caught as BinaryPinDriftError).reason).toBe("realpath_mismatch")
          }
        } finally {
          clearBinaryPinsMemoryCacheForTests()
          fs.rmSync(caseDir, { recursive: true, force: true })
        }
      }
    )
  )
})
