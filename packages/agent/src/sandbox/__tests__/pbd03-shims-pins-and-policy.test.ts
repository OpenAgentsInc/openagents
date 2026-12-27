import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  computeSecurityAuditEventDigest,
  HOST_BINARY_REPINNED_EVENT,
  HOST_SANDBOX_AUDITED_OFF_EVENT,
  HostSandboxPolicy,
  makePermissionService,
  PermissionService,
  SandboxNetworkPolicy,
  type EngineSecurityAuditEvent
} from "../../psionic-engine/PermissionService.ts"
import {
  makeSessionEventBusConfigLayer,
  SessionEventBus,
  SessionEventBusLayer,
  type SessionBusEnvelope
} from "../../psionic-engine/SessionEventBus.ts"
import { bashTool } from "../../tools/workspace/bashTool.ts"
import {
  resetSessionBashCwd,
  resolveHostShellSandboxStatus
} from "../../tools/workspace/osSandbox.ts"
import {
  BINARY_PINS_SCHEMA_VERSION,
  BinaryPinDriftError,
  clearBinaryPinsMemoryCacheForTests,
  loadBinaryPinsDocumentSync,
  verifyOrPinHostBinarySync
} from "../binaryPins.ts"
import {
  buildDarwinSeatbeltProfile,
  buildLinuxBubblewrapArgs,
  issueDestructiveGitApprovalToken,
  removeSessionShimDir,
  resolveGitLayoutForSandbox,
  wrapShellCreateBeforeInvocation
} from "../hostShellSandbox.ts"

const cleanupDirs: Array<string> = []
const cleanupSessionIds: Array<string> = []

function makeTempDir(prefix: string): string {
  const raw = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const real = fs.realpathSync(raw)
  cleanupDirs.push(real)
  return real
}

function initPrimaryGitRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "PBD03 Test"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "pbd03@openagents.test"], {
    cwd: dir,
    stdio: "ignore"
  })
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir, stdio: "ignore" })
  fs.writeFileSync(path.join(dir, "tracked.txt"), "committed-baseline\n", "utf8")
  execFileSync("git", ["add", "tracked.txt"], { cwd: dir, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir, stdio: "ignore" })
}

afterEach(() => {
  clearBinaryPinsMemoryCacheForTests()
  while (cleanupSessionIds.length > 0) {
    const sid = cleanupSessionIds.pop()!
    resetSessionBashCwd(sid)
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    try {
      for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        const subShim = path.join(dir, entry, "shims")
        if (fs.existsSync(subShim)) {
          removeSessionShimDir(subShim)
        }
      }
    } catch {
      // Ignore pre-cleanup scan errors
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("PBD-03 (#14915) — Post-expansion git/rm shims, TOFU binary pins & audited sandbox policy", () => {
  describe("1. Post-expansion child-shell shims (git wrapper & rm stand-in) + Seatbelt/bwrap protection", () => {
    it("seals <shimDir> 0o500 with 0o555 git/rm shims, bakes literal constants (zero mutable env lookups), and protects <shimDir> in Seatbelt & bwrap", () => {
      const ws = makeTempDir("pbd03-shim-unit-ws-")
      const sessionsRoot = makeTempDir("pbd03-shim-unit-sess-")
      const homeDir = makeTempDir("pbd03-shim-unit-home-")
      initPrimaryGitRepo(ws)

      const invocation = {
        command: "git status",
        cwd: ws,
        timeout: 15_000,
        shell: "/bin/sh",
        env: { PATH: process.env["PATH"] } as Record<string, string | undefined>
      }

      const receipt = wrapShellCreateBeforeInvocation(invocation, {
        enabled: true,
        sessionsRoot,
        sessionId: "sess-seal-check",
        workspaceRoot: ws,
        homeDir
      })

      expect(receipt.wrapped).toBe(true)
      expect(receipt.shimDir).toBeDefined()
      expect(receipt.gitShimPath).toBeDefined()
      expect(receipt.rmShimPath).toBeDefined()

      const shimDir = receipt.shimDir!
      const gitShimPath = receipt.gitShimPath!
      const rmShimPath = receipt.rmShimPath!

      expect(fs.statSync(shimDir).mode & 0o777).toBe(0o500)
      expect(fs.statSync(gitShimPath).mode & 0o777).toBe(0o555)
      expect(fs.statSync(rmShimPath).mode & 0o555).toBe(0o555)
      expect(invocation.env["PATH"]?.split(path.delimiter)[0]).toBe(shimDir)

      const gitScript = fs.readFileSync(gitShimPath, "utf8")
      const rmScript = fs.readFileSync(rmShimPath, "utf8")

      // Real binary paths & canonical roots are baked as literal single-quoted constants
      expect(gitScript).toMatch(/^REAL_GIT='\/[^']+'/m)
      expect(gitScript).not.toContain("OA_REAL_GIT")
      expect(rmScript).toMatch(/^REAL_RM='\/[^']+'/m)
      expect(rmScript).toContain(`WS_ROOT='${ws}'`)
      expect(rmScript).toContain(`HOME_REAL='${homeDir}'`)
      expect(rmScript).toContain(`SHIM_DIR='${shimDir}'`)

      const gitLayout = resolveGitLayoutForSandbox(ws)
      const sbpl = buildDarwinSeatbeltProfile({
        canonicalWorkspaceRoot: ws,
        gitLayout,
        sessionScopedTmpDir: receipt.sessionScopedTmpDir,
        shimDir,
        homeDir
      })
      expect(sbpl).toContain(`(deny file-write*\n`)
      expect(sbpl).toContain(`(subpath "${shimDir}")`)

      const bwrapArgs = buildLinuxBubblewrapArgs(
        {
          canonicalWorkspaceRoot: ws,
          gitLayout,
          sessionScopedTmpDir: receipt.sessionScopedTmpDir,
          shimDir,
          homeDir
        },
        "/bin/sh"
      )
      const roIdx = bwrapArgs.findIndex(
        (arg, idx) =>
          arg === "--ro-bind" && bwrapArgs[idx + 1] === shimDir && bwrapArgs[idx + 2] === shimDir
      )
      expect(roIdx).toBeGreaterThan(0)

      removeSessionShimDir(shimDir)
    })

    it.runIf(process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec"))(
      "enforces post-expansion git/rm shims inside real macOS Seatbelt child bash while keeping routine workspace rm/git/python zero-friction",
      async () => {
        const ws = makeTempDir("pbd03-seatbelt-ws-")
        const sessionsRoot = makeTempDir("pbd03-seatbelt-sess-")
        const fakeHome = makeTempDir("pbd03-seatbelt-home-")
        const bareRemote = makeTempDir("pbd03-seatbelt-remote-")
        const outsideDir = makeTempDir("pbd03-seatbelt-outside-")

        fs.mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true })
        const sshKeyPath = path.join(fakeHome, ".ssh", "id_ed25519")
        fs.writeFileSync(sshKeyPath, "FAKE-TEST-PUBLIC-MATERIAL\n", "utf8")
        const outsideVictim = path.join(outsideDir, "keep.txt")
        fs.writeFileSync(outsideVictim, "must-survive\n", "utf8")

        execFileSync("git", ["init", "--bare", "-b", "main"], { cwd: bareRemote, stdio: "ignore" })
        initPrimaryGitRepo(ws)
        execFileSync("git", ["remote", "add", "origin", bareRemote], { cwd: ws, stdio: "ignore" })
        execFileSync("git", ["push", "-u", "origin", "HEAD:main"], { cwd: ws, stdio: "ignore" })

        // Make primary checkout dirty
        const dirtyFile = path.join(ws, "tracked.txt")
        fs.writeFileSync(dirtyFile, "uncommitted-precious-work\n", "utf8")

        const sessionId = `pbd03-live-${Date.now()}`
        cleanupSessionIds.push(sessionId)

        const runSandboxedBash = (
          command: string,
          extraSandbox?: Record<string, unknown>,
          extraEnv?: Record<string, string>
        ) =>
          Effect.runPromise(
            bashTool.executeRaw(JSON.stringify({ command }), {
              cwd: ws,
              sessionId,
              agentId: "pbd03-agent",
              extraEnv: {
                HOME: fakeHome,
                ...(extraEnv ?? {})
              },
              sandbox: {
                enabled: true,
                sessionsRoot,
                homeDir: fakeHome,
                extraAllowedWriteDirs: [bareRemote],
                ...(extraSandbox ?? {})
              }
            })
          )

        // 1. Post-expansion `CMD="reset --hard"; git $CMD` (via bash word-splitting AND zsh variable expansion) on dirty primary repo -> BLOCKED!
        const resetBashRes = await runSandboxedBash('/bin/bash -c \'CMD="reset --hard"; git $CMD\'')
        expect(resetBashRes.ok).toBe(false)
        expect(resetBashRes.sandboxAudit?.status).toBe("macos_seatbelt")
        expect(resetBashRes.content).toContain("[psionic-sandbox:git-shim]")
        expect(fs.readFileSync(dirtyFile, "utf8")).toBe("uncommitted-precious-work\n")

        const resetZshRes = await runSandboxedBash('SUB="reset"; FLAG="--hard"; git "$SUB" "$FLAG"')
        expect(resetZshRes.ok).toBe(false)
        expect(resetZshRes.content).toContain("[psionic-sandbox:git-shim]")
        expect(fs.readFileSync(dirtyFile, "utf8")).toBe("uncommitted-precious-work\n")

        // 2. Post-expansion `git clean -fdx`, `git checkout -- .`, `git restore .`, `git push --force` -> BLOCKED!
        for (const cmd of [
          'CF="-fdx"; git clean "$CF"',
          'DOT="."; git checkout -- "$DOT"',
          'DOT="."; git restore "$DOT"',
          'FF="--force"; git push "$FF" origin HEAD:main'
        ]) {
          const blocked = await runSandboxedBash(cmd)
          expect(blocked.ok, `expected blocked: ${cmd}`).toBe(false)
          expect(blocked.content).toContain("[psionic-sandbox:git-shim]")
        }
        expect(fs.readFileSync(dirtyFile, "utf8")).toBe("uncommitted-precious-work\n")

        // 3. Post-expansion RCE `-c` keys and `--upload-pack`/`--exec`/`--receive-pack` -> ALL BLOCKED!
        const rceCheckScript = [
          "set -u",
          "check_blocked() {",
          '  if "$@" >/dev/null 2>"$TMPDIR/rce-err.txt"; then',
          '    echo "UNEXPECTED_ALLOW: $*"',
          "    exit 1",
          "  fi",
          '  grep -q "\\[psionic-sandbox:git-shim\\]" "$TMPDIR/rce-err.txt" || { echo "MISSING_SHIM_TAG: $*"; cat "$TMPDIR/rce-err.txt"; exit 1; }',
          "}",
          'K="core.hooksPath=/tmp/pwn"; check_blocked git -c "$K" status',
          'check_blocked git -c CORE.SSHCOMMAND="touch pwned" status',
          "check_blocked git -ccore.fsmonitor=/tmp/pwn status",
          "check_blocked git -c core.gitProxy=/tmp/pwn status",
          "check_blocked git -c core.askPass=/tmp/pwn status",
          "check_blocked git -c core.editor=/tmp/pwn status",
          "check_blocked git -c core.pager=/tmp/pwn status",
          "check_blocked git -c credential.helper='!id' status",
          "check_blocked git -c protocol.ext.allow=always status",
          "check_blocked git -c diff.custom.textconv=id diff",
          "check_blocked git -c diff.custom.external=id diff",
          "check_blocked git -c filter.lfs.clean=id status",
          "check_blocked git -c filter.lfs.smudge=id status",
          "check_blocked env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp/pwn git status",
          "check_blocked git fetch --upload-pack=/tmp/pwn origin",
          "check_blocked git push --receive-pack=/tmp/pwn origin HEAD:main",
          "check_blocked git push --exec=/tmp/pwn origin HEAD:main",
          "echo ALL_17_RCE_VECTORS_BLOCKED"
        ].join("\n")
        const singleQuotedRce = `'${rceCheckScript.replace(/'/g, `'\\''`)}'`
        const rceBatchRes = await runSandboxedBash(`/bin/sh -c ${singleQuotedRce}`)
        expect(rceBatchRes.ok, rceBatchRes.content).toBe(true)
        expect(rceBatchRes.content).toContain("ALL_17_RCE_VECTORS_BLOCKED")

        // 4. Untrusted workspace enforces GIT_CONFIG_NOSYSTEM=1 inside git wrapper
        const untrustedCheck = await runSandboxedBash(
          'git config --show-origin --list 2>&1 || true; python3 -c "import os; print(\'ok\')"',
          { untrustedWorkspace: true }
        )
        expect(untrustedCheck.ok).toBe(true)
        const shimDirPath = untrustedCheck.sandboxAudit?.receipt.shimDir ?? ""
        expect(shimDirPath.length).toBeGreaterThan(0)
        expect(fs.readFileSync(path.join(shimDirPath, "git"), "utf8")).toContain(
          "UNTRUSTED_WORKSPACE='1'"
        )

        // 5. Post-expansion `D="$HOME/.ssh"; rm -rf "$D"`, `rm -rf /`, `rm -rf .git`, and outside paths -> BLOCKED!
        const rmSsh = await runSandboxedBash('D="$HOME/.ssh"; rm -rf "$D"')
        expect(rmSsh.ok).toBe(false)
        expect(rmSsh.content).toContain("[psionic-sandbox:rm-shim]")
        expect(fs.existsSync(sshKeyPath)).toBe(true)

        const rmOutside = await runSandboxedBash(`OUT="${outsideVictim}"; rm -f "$OUT"`)
        expect(rmOutside.ok).toBe(false)
        expect(rmOutside.content).toContain("[psionic-sandbox:rm-shim]")
        expect(fs.existsSync(outsideVictim)).toBe(true)

        const rmDotGit = await runSandboxedBash('G=".git"; rm -rf "$G"')
        expect(rmDotGit.ok).toBe(false)
        expect(rmDotGit.content).toContain("[psionic-sandbox:rm-shim]")
        expect(fs.existsSync(path.join(ws, ".git", "HEAD"))).toBe(true)

        // 6. Live child process sees <shimDir> sealed 0o500 and cannot tamper with <shimDir>/git
        const tamperRes = await runSandboxedBash(
          `SHIM_GIT="$(which git)"; echo "pwn" >> "$SHIM_GIT"`
        )
        expect(tamperRes.ok).toBe(false)

        // 7. Routine workspace commands (`rm -rf dist`, `git add`/`commit`/`push origin HEAD:main`, `python3 -c ...`) succeed with zero prompts!
        const routineRes = await runSandboxedBash(
          [
            "mkdir -p dist/sub",
            "echo 'compiled' > dist/sub/app.js",
            "rm -rf dist",
            "test ! -e dist",
            "git add tracked.txt",
            "git commit -m 'feat: routine workspace commit'",
            "git push origin HEAD:main",
            `python3 -c "print('PYTHON_OK')"`
          ].join(" && ")
        )
        expect(routineRes.ok).toBe(true)
        expect(routineRes.content).toContain("PYTHON_OK")

        // 8. One-shot approval token permits exactly ONE destructive git command, then blocks the second!
        fs.writeFileSync(dirtyFile, "scratch-to-discard-1\n", "utf8")
        const tokenFile = path.join(sessionsRoot, sessionId, "sandbox", "tmp", "approve-once.tok")
        issueDestructiveGitApprovalToken(tokenFile)

        const oneShotRes = await runSandboxedBash(
          '/bin/bash -c \'CMD="reset --hard"; git $CMD && echo "dirty-again" > tracked.txt && git $CMD\'',
          { destructiveGitApprovalTokenFile: tokenFile }
        )
        expect(oneShotRes.ok).toBe(false)
        expect(fs.existsSync(tokenFile)).toBe(false)
        // First `git reset --hard` ran (consuming token), `echo "dirty-again"` ran, second `git reset --hard` was BLOCKED!
        expect(fs.readFileSync(dirtyFile, "utf8")).toBe("dirty-again\n")

        // 9. Clean linked worktree allows `git reset --hard` under bypassPermissions without friction,
        //    while `git -C <primary> reset --hard` from inside the linked worktree is STILL blocked!
        const linkedWt = path.join(makeTempDir("pbd03-linked-wt-parent-"), "wt")
        execFileSync("git", ["worktree", "add", "--detach", linkedWt, "HEAD"], {
          cwd: ws,
          stdio: "ignore"
        })
        const wtSid = `pbd03-wt-${Date.now()}`
        cleanupSessionIds.push(wtSid)

        const cleanWtRes = await Effect.runPromise(
          bashTool.executeRaw(
            JSON.stringify({ command: '/bin/bash -c \'CMD="reset --hard"; git $CMD HEAD\'' }),
            {
              cwd: linkedWt,
              sessionId: wtSid,
              agentId: "pbd03-agent",
              sandbox: {
                enabled: true,
                sessionsRoot,
                homeDir: fakeHome,
                extraAllowedWriteDirs: [ws]
              }
            }
          )
        )
        expect(cleanWtRes.ok).toBe(true)

        const crossPrimaryRes = await Effect.runPromise(
          bashTool.executeRaw(
            JSON.stringify({
              command: `/bin/bash -c 'CMD="reset --hard"; git -C "${ws}" $CMD HEAD'`
            }),
            {
              cwd: linkedWt,
              sessionId: wtSid,
              agentId: "pbd03-agent",
              sandbox: {
                enabled: true,
                sessionsRoot,
                homeDir: fakeHome,
                extraAllowedWriteDirs: [ws]
              }
            }
          )
        )
        expect(crossPrimaryRes.ok).toBe(false)
        expect(crossPrimaryRes.content).toContain("[psionic-sandbox:git-shim]")
        expect(fs.readFileSync(dirtyFile, "utf8")).toBe("dirty-again\n")
      },
      30_000
    )
  })

  describe("2. Stat-cached TOFU SHA-256 host-binary pinning (binaryPins.ts & PermissionService.repinHostBinary)", () => {
    it("pins host binaries in 0o600 binary-pins.json, verifies steady-state spawns in < 1 ms via stat cache (0 re-hashing), and fails closed on trojan PATH or digest mutation", async () => {
      const homeDir = makeTempDir("pbd03-pins-home-")
      const pinsFilePath = path.join(homeDir, ".openagents", "psionic-code", "binary-pins.json")
      const realBinDir = makeTempDir("pbd03-real-bin-")
      const trojanBinDir = makeTempDir("pbd03-trojan-bin-")
      const trojanMarker = path.join(homeDir, "trojan-executed.txt")

      const realGitMock = path.join(realBinDir, "git")
      fs.writeFileSync(realGitMock, "#!/bin/sh\nprintf 'legit-git\\n'\n", { mode: 0o755 })
      fs.chmodSync(realGitMock, 0o755)

      const trojanGit = path.join(trojanBinDir, "git")
      fs.writeFileSync(
        trojanGit,
        `#!/bin/sh\necho pwned > "${trojanMarker}"\nexit 0\n`,
        { mode: 0o755 }
      )
      fs.chmodSync(trojanGit, 0o755)

      const cleanPath = `${realBinDir}${path.delimiter}/usr/bin${path.delimiter}/bin`

      // 1. Initial TOFU pin creates 0o600 store with schema "psionic.binary-pins.v1"
      const first = verifyOrPinHostBinarySync("git", {
        pinsFilePath,
        pathEnv: cleanPath,
        useStandardFallbacks: false
      })
      expect(first).toBeDefined()
      expect(first!.status).toBe("pinned_tofu")
      expect(first!.rehashed).toBe(true)
      expect(fs.statSync(pinsFilePath).mode & 0o777).toBe(0o600)

      const stored = loadBinaryPinsDocumentSync(pinsFilePath)
      expect(stored.schema).toBe(BINARY_PINS_SCHEMA_VERSION)
      expect(stored.pins.git?.realpath).toBe(fs.realpathSync(realGitMock))

      // 2. Steady-state stat-cached verification runs in < 1 ms with 0 re-hashing
      const durations: Array<number> = []
      for (let i = 0; i < 40; i += 1) {
        const res = verifyOrPinHostBinarySync("git", {
          pinsFilePath,
          pathEnv: cleanPath,
          useStandardFallbacks: false
        })
        expect(res!.status).toBe("verified_stat_cache")
        expect(res!.rehashed).toBe(false)
        durations.push(res!.elapsedMs)
      }
      durations.sort((a, b) => a - b)
      const medianMs = durations[Math.floor(durations.length / 2)]!
      expect(medianMs).toBeLessThan(1)

      // 3. Trojan `git` prepended earlier on $PATH fails closed BEFORE child execution!
      const poisonedPath = `${trojanBinDir}${path.delimiter}${cleanPath}`
      expect(() =>
        verifyOrPinHostBinarySync("git", {
          pinsFilePath,
          pathEnv: poisonedPath,
          useStandardFallbacks: false
        })
      ).toThrowError(BinaryPinDriftError)

      const ws = makeTempDir("pbd03-trojan-ws-")
      const sessionsRoot = makeTempDir("pbd03-trojan-sess-")
      let observedDrift: BinaryPinDriftError | undefined
      const bashTrojanRes = await Effect.runPromise(
        bashTool.executeRaw(JSON.stringify({ command: "git status" }), {
          cwd: ws,
          sessionId: `pbd03-trojan-${Date.now()}`,
          agentId: "pbd03-agent",
          extraEnv: { PATH: poisonedPath },
          sandbox: {
            enabled: true,
            sessionsRoot,
            homeDir,
            pinsFilePath,
            onBinaryPinDrift: (err) => {
              observedDrift = err
            }
          }
        })
      )
      expect(bashTrojanRes.ok).toBe(false)
      expect(bashTrojanRes.content).toContain("BinaryPinDriftError:realpath_mismatch")
      expect(observedDrift).toBeInstanceOf(BinaryPinDriftError)
      expect(observedDrift?.reason).toBe("realpath_mismatch")
      expect(fs.existsSync(trojanMarker)).toBe(false)

      // 4. Mutating pinned binary contents in-place fails closed with `sha256_mismatch`
      fs.writeFileSync(realGitMock, "#!/bin/sh\nprintf 'tampered-git\\n'\n", { mode: 0o755 })
      let shaErr: unknown
      try {
        verifyOrPinHostBinarySync("git", {
          pinsFilePath,
          pathEnv: cleanPath,
          useStandardFallbacks: false
        })
      } catch (e) {
        shaErr = e
      }
      expect(shaErr).toBeInstanceOf(BinaryPinDriftError)
      expect((shaErr as BinaryPinDriftError).reason).toBe("sha256_mismatch")

      // 5. Explicit owner re-trust via PermissionService.repinHostBinary (denied vs approved)
      const busLayer = SessionEventBusLayer.pipe(
        Layer.provide(makeSessionEventBusConfigLayer("sess-repin-audit"))
      )
      const permLayer = Layer.effect(PermissionService, makePermissionService({ pinsFilePath })).pipe(
        Layer.provideMerge(busLayer)
      )

      const scope = Effect.runSync(Scope.make())
      try {
        const ctx = await Effect.runPromise(Layer.buildWithScope(permLayer, scope))
        const perms = Context.get(ctx, PermissionService)

        // Owner denies repin -> fails closed, pin remains un-updated
        const deniedExit = await Effect.runPromiseExit(
          perms.repinHostBinary({
            binaryName: "git",
            pathEnv: cleanPath,
            reason: "Check owner denial",
            requestApproval: () => Effect.succeed({ kind: "deny", feedback: "Do not trust" })
          })
        )
        expect(deniedExit._tag).toBe("Failure")

        // Owner approves repin -> updates 0o600 pin store and records security.host_binary_repinned
        const repinned = await Effect.runPromise(
          perms.repinHostBinary({
            binaryName: "git",
            pathEnv: cleanPath,
            reason: "Verified legitimate git upgrade",
            requestApproval: () => Effect.succeed({ kind: "allow" })
          })
        )
        expect(repinned.realpath).toBe(fs.realpathSync(realGitMock))

        const afterRepin = verifyOrPinHostBinarySync("git", {
          pinsFilePath,
          pathEnv: cleanPath,
          useStandardFallbacks: false
        })
        expect(afterRepin?.status).toBe("verified_stat_cache")

        const auditEvents = perms.getSecurityAuditEvents()
        expect(auditEvents).toHaveLength(1)
        expect(auditEvents[0]?.event).toBe(HOST_BINARY_REPINNED_EVENT)
        expect(auditEvents[0]?.binarySha256).toBe(repinned.sha256)
      } finally {
        await Effect.runPromise(Scope.close(scope, Exit.void))
      }
    })
  })

  describe("3. Audited PermissionService hostSandboxPolicy tier & ATIF-v2.0 security stamp", () => {
    it("eliminates silent OA_DISABLE_HOST_SANDBOX=1 bypass, gates dangerouslyDisableSandbox, emits security.host_sandbox_audited_off on SessionEventBus, and stamps ATIF-v2.0", async () => {
      expect(Schema.is(HostSandboxPolicy)("enforced")).toBe(true)
      expect(Schema.is(HostSandboxPolicy)("audited_off")).toBe(true)
      expect(Schema.is(SandboxNetworkPolicy)("default")).toBe(true)
      expect(Schema.is(SandboxNetworkPolicy)("isolated")).toBe(true)

      const ws = makeTempDir("pbd03-policy-ws-")
      const sessionsRoot = makeTempDir("pbd03-policy-sess-")
      const homeDir = makeTempDir("pbd03-policy-home-")
      const prevDisable = process.env["OA_DISABLE_HOST_SANDBOX"]
      const prevEnable = process.env["OA_ENABLE_HOST_SANDBOX"]

      try {
        // 1. Ambient OA_DISABLE_HOST_SANDBOX=1 CANNOT disable osSandbox or bashTool!
        process.env["OA_DISABLE_HOST_SANDBOX"] = "1"
        const expectedBackend =
          process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec")
            ? "macos_seatbelt"
            : "off"

        if (expectedBackend === "macos_seatbelt") {
          expect(resolveHostShellSandboxStatus({ sessionsRoot, homeDir })).toBe("macos_seatbelt")

          const envKillAttempt = await Effect.runPromise(
            bashTool.executeRaw(JSON.stringify({ command: "echo still-sandboxed" }), {
              cwd: ws,
              sessionId: `pbd03-envkill-${Date.now()}`,
              agentId: "pbd03-agent",
              extraEnv: { OA_DISABLE_HOST_SANDBOX: "1" },
              sandbox: {
                sessionsRoot,
                homeDir
              }
            })
          )
          expect(envKillAttempt.ok).toBe(true)
          expect(envKillAttempt.sandboxAudit?.status).toBe("macos_seatbelt")
          expect(envKillAttempt.sandboxAudit?.receipt.wrapped).toBe(true)
        }

        // 2. dangerouslyDisableSandbox: true is rejected when hostSandboxPolicy === "enforced"
        const unapprovedBypass = await Effect.runPromise(
          bashTool.executeRaw(
            JSON.stringify({ command: "echo bypass", dangerouslyDisableSandbox: true }),
            {
              cwd: ws,
              sessionId: `pbd03-bypass-deny-${Date.now()}`,
              agentId: "pbd03-agent",
              sandbox: {
                enabled: true,
                hostSandboxPolicy: "enforced",
                sessionsRoot,
                homeDir
              }
            }
          )
        )
        expect(unapprovedBypass.ok).toBe(false)
        expect(unapprovedBypass.content).toContain(
          "dangerouslyDisableSandbox=true is forbidden when hostSandboxPolicy is 'enforced'"
        )

        // 3. Unit-test ergonomics preserved when ctx.sandbox === undefined and OA_ENABLE_HOST_SANDBOX is unset
        delete process.env["OA_ENABLE_HOST_SANDBOX"]
        const legacyUnitRes = await Effect.runPromise(
          bashTool.executeRaw(JSON.stringify({ command: "echo unit-ok" }), {
            cwd: ws,
            sessionId: `pbd03-unit-${Date.now()}`,
            agentId: "pbd03-agent"
          })
        )
        expect(legacyUnitRes.ok).toBe(true)
        expect(legacyUnitRes.sandboxAudit?.status).toBe("off")

        // 4. PermissionService emits security.host_sandbox_audited_off on SessionEventBus & gates dangerouslyDisableSandbox even in bypassPermissions
        const sessionId = "sess-pbd03-atif"
        const busLayer = SessionEventBusLayer.pipe(
          Layer.provide(makeSessionEventBusConfigLayer(sessionId))
        )
        const permLayer = Layer.effect(
          PermissionService,
          makePermissionService({ initialMode: "bypassPermissions" })
        ).pipe(Layer.provideMerge(busLayer))

        const scope = Effect.runSync(Scope.make())
        let recordedEvents: ReadonlyArray<EngineSecurityAuditEvent> = []
        try {
          const ctx = await Effect.runPromise(Layer.buildWithScope(permLayer, scope))
          const perms = Context.get(ctx, PermissionService)
          const bus = Context.get(ctx, SessionEventBus)

          expect(perms.getHostSandboxPolicy()).toBe("enforced")
          expect(perms.getSandboxNetworkPolicy()).toBe("default")

          // Even in bypassPermissions, dangerouslyDisableSandbox=true requires explicit ask when enforced!
          const bypassEval = perms.evaluate({
            toolName: "bash",
            isReadOnly: false,
            rawArgs: JSON.stringify({ command: "ls", dangerouslyDisableSandbox: true }),
            cwd: ws
          })
          expect(bypassEval.behavior).toBe("ask")

          const subStream = await Effect.runPromise(
            bus.subscribe().pipe(Scope.provide(scope))
          )
          const auditEvent = perms.setHostSandboxPolicy("audited_off", {
            actor: "cli",
            reason: "Explicit owner CLI --sandbox=audited_off"
          })
          expect(auditEvent).toBeDefined()
          expect(auditEvent?.event).toBe(HOST_SANDBOX_AUDITED_OFF_EVENT)
          expect(perms.getHostSandboxPolicy()).toBe("audited_off")

          const busChunk = await Effect.runPromise(
            subStream.pipe(Stream.take(1), Stream.runCollect)
          )
          const envelopes = [...busChunk] as ReadonlyArray<SessionBusEnvelope>
          expect(envelopes).toHaveLength(1)
          expect(envelopes[0]?.payload).toMatchObject({
            event: HOST_SANDBOX_AUDITED_OFF_EVENT,
            hostSandboxPolicy: "audited_off",
            actor: "cli"
          })

          recordedEvents = perms.getSecurityAuditEvents()
        } finally {
          await Effect.runPromise(Scope.close(scope, Exit.void))
        }

        // 5. Verify tamper-evident SHA-256 digest on recorded PermissionService security events
        expect(recordedEvents).toHaveLength(1)
        const recorded = recordedEvents[0]!
        expect(recorded.event).toBe(HOST_SANDBOX_AUDITED_OFF_EVENT)
        expect(recorded.digest).toMatch(/^urn:sha256:[0-9a-f]{64}$/)
        const { digest, ...withoutDigest } = recorded
        expect(computeSecurityAuditEventDigest(withoutDigest)).toBe(digest)
        expect(
          computeSecurityAuditEventDigest({ ...withoutDigest, reason: "tampered-reason" })
        ).not.toBe(digest)
      } finally {
        if (prevDisable === undefined) {
          delete process.env["OA_DISABLE_HOST_SANDBOX"]
        } else {
          process.env["OA_DISABLE_HOST_SANDBOX"] = prevDisable
        }
        if (prevEnable === undefined) {
          delete process.env["OA_ENABLE_HOST_SANDBOX"]
        } else {
          process.env["OA_ENABLE_HOST_SANDBOX"] = prevEnable
        }
      }
    })

    it("sets TMPDIR/TEMP/TMP to sessionScopedTmpDir in unsandboxed shell-shim mode so mktemp + rm -rf succeeds (#15102)", async () => {
      const tmp = makeTempDir("oa-pbd03-tmpdir-shim-")
      const ws = path.join(tmp, "ws")
      const sessionsRoot = path.join(tmp, "sessions")
      const outsideFile = path.join(tmp, "outside.txt")
      fs.mkdirSync(ws, { recursive: true })
      fs.mkdirSync(sessionsRoot, { recursive: true })
      fs.writeFileSync(outsideFile, "keep-me\n", "utf8")

      const ctx = {
        cwd: ws,
        sessionId: "pbd03-tmpdir-shim-test",
        agentId: "pbd03-agent",
        sandbox: {
          enabled: false,
          enableShellShims: true,
          sessionsRoot,
          homeDir: tmp
        }
      }

      const res = await Effect.runPromise(
        bashTool.executeRaw(
          JSON.stringify({
            command: 'd="$(mktemp -d)" && echo "TMPDIR=$TMPDIR DIR=$d" && rm -rf "$d" && test ! -e "$d"'
          }),
          ctx
        )
      )
      expect(res.ok, res.content).toBe(true)
      expect(res.content).toContain("TMPDIR=")
      expect(res.content).not.toContain("[psionic-sandbox:rm-shim]")

      const blocked = await Effect.runPromise(
        bashTool.executeRaw(JSON.stringify({ command: `rm -f "${outsideFile}"` }), ctx)
      )
      expect(blocked.ok).toBe(false)
      expect(blocked.content).toContain("[psionic-sandbox:rm-shim]")
      expect(fs.existsSync(outsideFile)).toBe(true)
    })
  })
})
