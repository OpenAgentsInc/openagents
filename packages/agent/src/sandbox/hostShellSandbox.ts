// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * OS Kernel-Enforced Host Shell Sandbox & `#29316` Bare-Git Escape Defense (#14270).
 *
 * Wraps OpenCode `ctx.shell.hook("create.before")` invocations in macOS Seatbelt
 * (`/usr/bin/sandbox-exec`) or Linux `bubblewrap` (`bwrap`) without mutating
 * `invocation.command` (preserving clean OpenCode `ShellPermissions` AST evaluation and UI labels).
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export const DEFAULT_MAX_SHELL_OUTPUT_BYTES = 2 * 1024 * 1024 * 1024 // 2 GiB

export type HostShellSandboxBackend = "macos_seatbelt" | "linux_bwrap" | "unsupported"

export interface GitSandboxLayout {
  readonly kind: "git_repo" | "git_worktree" | "git_subdir" | "non_git"
  readonly canonicalCwd: string
  readonly repoRoot?: string | undefined
  readonly gitDir?: string | undefined
  readonly commonGitDir?: string | undefined
}

export interface BareGitPreSnapshot {
  readonly canonicalCwd: string
  readonly isNonGitCwd: boolean
  readonly preExistingTopEntries: ReadonlySet<string>
  readonly hadGitDirBefore: boolean
}

export interface BuildHostSandboxProfileInput {
  readonly canonicalWorkspaceRoot: string
  readonly gitLayout: GitSandboxLayout
  readonly sessionScopedTmpDir: string
  readonly allowedWriteDirs?: ReadonlyArray<string> | undefined
  readonly deniedWriteDirs?: ReadonlyArray<string> | undefined
  readonly homeDir?: string | undefined
}

export interface WrapShellInvocationOptions {
  readonly enabled: boolean
  readonly sessionsRoot: string
  readonly sessionId?: string | undefined
  readonly workspaceRoot?: string | undefined
  readonly extraAllowedWriteDirs?: ReadonlyArray<string> | undefined
  readonly extraDeniedWriteDirs?: ReadonlyArray<string> | undefined
  readonly enforcePosixUlimit?: boolean | undefined
  readonly maxShellOutputBytes?: number | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
}

export interface WrappedShellInvocationReceipt {
  readonly wrapped: boolean
  readonly backend: HostShellSandboxBackend
  readonly canonicalCwd: string
  readonly sessionScopedTmpDir: string
  readonly pidFilePath?: string | undefined
  readonly profilePath?: string | undefined
}

/**
 * Resolves a path to its canonical real path on disk (`fs.realpathSync.native`),
 * resolving the nearest existing ancestor when leaf directories/files do not exist yet
 * (critical on macOS where `/var` -> `/private/var` and `/tmp` -> `/private/tmp`).
 */
export const resolveCanonicalSandboxPath = (rawPath: string): string => {
  const abs = path.resolve(rawPath)
  try {
    return fs.realpathSync.native(abs)
  } catch {
    const missingParts: Array<string> = []
    let cur = abs
    while (true) {
      const parent = path.dirname(cur)
      if (parent === cur) return abs
      missingParts.unshift(path.basename(cur))
      cur = parent
      try {
        const realBase = fs.realpathSync.native(cur)
        return path.join(realBase, ...missingParts)
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }
  }
}

let cachedLinuxBwrapPath: string | null | undefined

const findLinuxBwrapExecutable = (overridePath?: string): string | null => {
  if (overridePath) {
    return fs.existsSync(overridePath) ? overridePath : null
  }
  if (cachedLinuxBwrapPath !== undefined) return cachedLinuxBwrapPath
  for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]) {
    if (fs.existsSync(candidate)) {
      cachedLinuxBwrapPath = candidate
      return candidate
    }
  }
  try {
    const found = execFileSync("which", ["bwrap"], { encoding: "utf8", timeout: 1_500 }).trim()
    cachedLinuxBwrapPath = found.length > 0 && fs.existsSync(found) ? found : null
  } catch {
    cachedLinuxBwrapPath = null
  }
  return cachedLinuxBwrapPath
}

export const detectHostShellSandboxBackend = (opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
}): HostShellSandboxBackend => {
  const plat = opts?.platform ?? process.platform
  if (plat === "darwin") {
    const sbExec = opts?.sandboxExecPath ?? "/usr/bin/sandbox-exec"
    return fs.existsSync(sbExec) ? "macos_seatbelt" : "unsupported"
  }
  if (plat === "linux") {
    return findLinuxBwrapExecutable(opts?.bwrapPath) ? "linux_bwrap" : "unsupported"
  }
  return "unsupported"
}

export const resolveGitLayoutForSandbox = (rawCwd: string): GitSandboxLayout => {
  const canonicalCwd = resolveCanonicalSandboxPath(rawCwd)
  const dotGitPath = path.join(canonicalCwd, ".git")
  try {
    const st = fs.lstatSync(dotGitPath)
    if (st.isDirectory()) {
      const canonGit = resolveCanonicalSandboxPath(dotGitPath)
      return {
        kind: "git_repo",
        canonicalCwd,
        repoRoot: canonicalCwd,
        gitDir: canonGit,
        commonGitDir: canonGit
      }
    }
    if (st.isFile()) {
      const rawContent = fs.readFileSync(dotGitPath, "utf8").trim()
      const m = /^gitdir:\s*(.+)$/im.exec(rawContent)
      if (m) {
        const resolvedGitDir = resolveCanonicalSandboxPath(path.resolve(canonicalCwd, m[1]!.trim()))
        const commondirFile = path.join(resolvedGitDir, "commondir")
        let commonGitDir = resolvedGitDir
        if (fs.existsSync(commondirFile)) {
          const relCommon = fs.readFileSync(commondirFile, "utf8").trim()
          if (relCommon) {
            commonGitDir = resolveCanonicalSandboxPath(path.resolve(resolvedGitDir, relCommon))
          }
        }
        return {
          kind: "git_worktree",
          canonicalCwd,
          repoRoot: canonicalCwd,
          gitDir: resolvedGitDir,
          commonGitDir
        }
      }
    }
  } catch (err) { recordNonFatalError("hostShellSandbox", err) }

  // Climb ancestors to see if `canonicalCwd` is a subdirectory inside an existing git checkout
  let cur = canonicalCwd
  while (true) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    cur = parent
    const parentGit = path.join(cur, ".git")
    if (fs.existsSync(parentGit)) {
      const parentLayout = resolveGitLayoutForSandbox(cur)
      if (parentLayout.kind !== "non_git") {
        return {
          kind: "git_subdir",
          canonicalCwd,
          repoRoot: parentLayout.repoRoot,
          gitDir: parentLayout.gitDir,
          commonGitDir: parentLayout.commonGitDir
        }
      }
    }
  }

  return {
    kind: "non_git",
    canonicalCwd
  }
}

const escapeSbplString = (val: string): string =>
  val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')

const isSubpathOrSame = (childPath: string, parentPath: string): boolean => {
  if (childPath === parentPath) return true
  const prefix = parentPath.endsWith(path.sep) ? parentPath : `${parentPath}${path.sep}`
  return childPath.startsWith(prefix)
}

export const buildSensitiveReadDenyPaths = (
  canonicalWorkspaceRoot: string,
  rawHomeDir = os.homedir()
): ReadonlyArray<string> => {
  const home = resolveCanonicalSandboxPath(rawHomeDir)
  const candidates = [
    path.join(home, ".ssh"),
    path.join(home, ".aws"),
    path.join(home, ".gnupg"),
    path.join(home, ".config", "gcloud"),
    path.join(home, "Desktop"),
    path.join(home, "Documents"),
    path.join(home, "Downloads"),
    path.join(home, "Pictures"),
    path.join(home, "Movies"),
    path.join(home, "Music"),
    path.join(home, "Library", "Messages"),
    path.join(home, "Library", "Mail"),
    path.join(home, "Library", "Keychains"),
    path.join(home, "Library", "Safari")
  ].map(resolveCanonicalSandboxPath)

  // Exempt a folder only if the user explicitly rooted the active workspace inside it.
  return candidates.filter((denied) => !isSubpathOrSame(canonicalWorkspaceRoot, denied))
}

export const buildProtectedWriteDenyTargets = (
  input: BuildHostSandboxProfileInput
): {
  readonly subpaths: ReadonlyArray<string>
  readonly literals: ReadonlyArray<string>
} => {
  const home = resolveCanonicalSandboxPath(input.homeDir ?? os.homedir())
  const ws = input.canonicalWorkspaceRoot
  const subpaths = new Set<string>([
    path.join(ws, ".git", "hooks"),
    path.join(ws, ".agents"),
    path.join(ws, ".opencode"),
    ...(input.deniedWriteDirs ?? []).map(resolveCanonicalSandboxPath)
  ])
  const literals = new Set<string>([
    path.join(home, ".zshrc"),
    path.join(home, ".zshenv"),
    path.join(home, ".zprofile"),
    path.join(home, ".bashrc"),
    path.join(home, ".bash_profile"),
    path.join(home, ".profile"),
    path.join(home, ".gitconfig")
  ])

  const layout = input.gitLayout
  if (layout.gitDir) {
    subpaths.add(path.join(layout.gitDir, "hooks"))
    literals.add(path.join(layout.gitDir, "config"))
    literals.add(path.join(layout.gitDir, "config.lock"))
  }
  if (layout.commonGitDir) {
    subpaths.add(path.join(layout.commonGitDir, "hooks"))
    literals.add(path.join(layout.commonGitDir, "config"))
    literals.add(path.join(layout.commonGitDir, "config.lock"))
  }
  if (layout.repoRoot && layout.repoRoot !== ws) {
    subpaths.add(path.join(layout.repoRoot, ".agents"))
    subpaths.add(path.join(layout.repoRoot, ".opencode"))
  }
  if (layout.kind === "git_worktree") {
    // Prevent rewriting the worktree `.git` pointer file to hijack `gitdir:`
    literals.add(path.join(ws, ".git"))
  }

  // Claude Code `#29316` bare-git `core.fsmonitor` escape defense:
  // In non-git working directories, block planting bare-repository `HEAD`, `config`, and `hooks/`
  // at the workspace root so subsequent host/IDE `git status` calls never treat `cwd` as a bare repo!
  if (layout.kind === "non_git") {
    if (!fs.existsSync(path.join(ws, "HEAD"))) {
      literals.add(path.join(ws, "HEAD"))
    }
    if (!fs.existsSync(path.join(ws, "config"))) {
      literals.add(path.join(ws, "config"))
      literals.add(path.join(ws, "config.lock"))
    }
    if (!fs.existsSync(path.join(ws, "hooks"))) {
      subpaths.add(path.join(ws, "hooks"))
    }
  }

  return {
    subpaths: [...subpaths],
    literals: [...literals]
  }
}

/**
 * Generates a deterministic macOS Seatbelt (`sandbox-exec`) SBPL profile.
 */
export const buildDarwinSeatbeltProfile = (input: BuildHostSandboxProfileInput): string => {
  const ws = resolveCanonicalSandboxPath(input.canonicalWorkspaceRoot)
  const stmp = resolveCanonicalSandboxPath(input.sessionScopedTmpDir)
  const readDenies = buildSensitiveReadDenyPaths(ws, input.homeDir)
  const writeAllows = new Set<string>([ws, stmp])
  if (input.gitLayout.gitDir) writeAllows.add(input.gitLayout.gitDir)
  if (input.gitLayout.commonGitDir) writeAllows.add(input.gitLayout.commonGitDir)
  for (const extra of input.allowedWriteDirs ?? []) {
    if (extra.trim().length > 0) {
      writeAllows.add(resolveCanonicalSandboxPath(extra))
    }
  }

  const protectedWrites = buildProtectedWriteDenyTargets({
    ...input,
    canonicalWorkspaceRoot: ws,
    sessionScopedTmpDir: stmp
  })

  const lines: Array<string> = [
    "(version 1)",
    "(allow default)"
  ]

  if (readDenies.length > 0) {
    lines.push("(deny file-read*")
    for (const p of readDenies) {
      lines.push(`  (subpath "${escapeSbplString(p)}")`)
    }
    lines.push(")")
  }

  lines.push("(deny file-write*)")
  lines.push("(allow file-write*")
  for (const dev of [
    "/dev/null",
    "/dev/zero",
    "/dev/tty",
    "/dev/ptmx",
    "/dev/dtracehelper",
    "/dev/urandom",
    "/dev/random"
  ]) {
    lines.push(`  (literal "${dev}")`)
  }
  lines.push('  (regex #"^/dev/ttys[0-9]+$")')
  for (const allowed of writeAllows) {
    lines.push(`  (subpath "${escapeSbplString(allowed)}")`)
  }
  lines.push(")")

  if (protectedWrites.subpaths.length > 0 || protectedWrites.literals.length > 0) {
    lines.push("(deny file-write*")
    for (const sp of protectedWrites.subpaths) {
      lines.push(`  (subpath "${escapeSbplString(sp)}")`)
    }
    for (const lit of protectedWrites.literals) {
      lines.push(`  (literal "${escapeSbplString(lit)}")`)
    }
    lines.push(")")
  }

  // Allow `mkdir .git/hooks` (`file-write-create` on the directory literal only) and non-executable
  // `*.sample` template copies so `git init` succeeds while executable hooks (`pre-commit`,
  // `fsmonitor-watchman`, etc.) and `.git/hooks` unlinking remain kernel-denied.
  lines.push(`(allow file-write-create (literal "${escapeSbplString(path.join(ws, ".git", "hooks"))}"))`)
  lines.push('(allow file-write* (regex #"\\.git/hooks/[^/]+\\.sample$"))')

  return `${lines.join("\n")}\n`
}

/**
 * Generates Linux `bubblewrap` (`bwrap`) CLI arguments enforcing equivalent write/read isolation.
 */
export const buildLinuxBubblewrapArgs = (
  input: BuildHostSandboxProfileInput,
  realShell: string
): ReadonlyArray<string> => {
  const ws = resolveCanonicalSandboxPath(input.canonicalWorkspaceRoot)
  const stmp = resolveCanonicalSandboxPath(input.sessionScopedTmpDir)
  const args: Array<string> = [
    "--die-with-parent",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc"
  ]

  const writeAllows = new Set<string>([ws, stmp])
  if (input.gitLayout.gitDir) writeAllows.add(input.gitLayout.gitDir)
  if (input.gitLayout.commonGitDir) writeAllows.add(input.gitLayout.commonGitDir)
  for (const extra of input.allowedWriteDirs ?? []) {
    if (extra.trim().length > 0) writeAllows.add(resolveCanonicalSandboxPath(extra))
  }
  for (const writable of writeAllows) {
    if (fs.existsSync(writable)) {
      args.push("--bind", writable, writable)
    }
  }

  for (const readDeny of buildSensitiveReadDenyPaths(ws, input.homeDir)) {
    if (fs.existsSync(readDeny)) {
      try {
        if (fs.statSync(readDeny).isDirectory()) {
          args.push("--tmpfs", readDeny)
        }
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }
  }

  const protectedWrites = buildProtectedWriteDenyTargets({
    ...input,
    canonicalWorkspaceRoot: ws,
    sessionScopedTmpDir: stmp
  })
  for (const p of [...protectedWrites.subpaths, ...protectedWrites.literals]) {
    if (fs.existsSync(p)) {
      args.push("--ro-bind", p, p)
    }
  }

  args.push("--", realShell)
  return args
}

const ensureExecutableLauncherScript = (launcherDir: string, shellBasename: string): string => {
  fs.mkdirSync(launcherDir, { recursive: true })
  const safeBase = /^[a-z0-9._-]+$/i.test(shellBasename) ? shellBasename : "zsh"
  const launcherPath = path.join(launcherDir, safeBase)
  const script = [
    "#!/bin/sh",
    'if [ -n "$OA_SANDBOX_PID_FILE" ]; then printf "%s" "$$" > "$OA_SANDBOX_PID_FILE" 2>/dev/null || true; fi',
    'if [ -n "$OA_SANDBOX_ULIMIT_BLOCKS" ]; then ulimit -f "$OA_SANDBOX_ULIMIT_BLOCKS" 2>/dev/null || true; fi',
    'if [ "$OA_SANDBOX_BACKEND" = "macos_seatbelt" ] && [ -n "$OA_SANDBOX_PROFILE" ]; then',
    '  exec "${OA_SANDBOX_EXEC_BIN:-/usr/bin/sandbox-exec}" -f "$OA_SANDBOX_PROFILE" "$OA_SANDBOX_REAL_SHELL" "$@"',
    'elif [ "$OA_SANDBOX_BACKEND" = "linux_bwrap" ] && [ -n "$OA_SANDBOX_BWRAP_RUNNER" ]; then',
    '  exec "$OA_SANDBOX_BWRAP_RUNNER" "$@"',
    "else",
    '  exec "$OA_SANDBOX_REAL_SHELL" "$@"',
    "fi",
    ""
  ].join("\n")

  if (!fs.existsSync(launcherPath) || fs.readFileSync(launcherPath, "utf8") !== script) {
    fs.writeFileSync(launcherPath, script, { encoding: "utf8", mode: 0o755 })
    fs.chmodSync(launcherPath, 0o755)
  }
  return launcherPath
}

export const wrapShellCreateBeforeInvocation = (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions
): WrappedShellInvocationReceipt => {
  const canonicalCwd = resolveCanonicalSandboxPath(invocation.cwd)
  const rawWs = opts.workspaceRoot ? resolveCanonicalSandboxPath(opts.workspaceRoot) : canonicalCwd
  const canonicalWorkspaceRoot = isSubpathOrSame(canonicalCwd, rawWs) ? rawWs : canonicalCwd
  const sidSegment =
    (opts.sessionId ?? invocation.env["OPENCODE_SESSION_ID"] ?? "default").replace(
      /[^a-zA-Z0-9._-]/g,
      "_"
    ) || "default"
  const sessionSandboxDir = path.join(opts.sessionsRoot, sidSegment, "sandbox")
  const sessionScopedTmpDir = path.join(sessionSandboxDir, "tmp")
  fs.mkdirSync(sessionScopedTmpDir, { recursive: true })
  const canonicalTmp = resolveCanonicalSandboxPath(sessionScopedTmpDir)

  if (!opts.enabled) {
    return {
      wrapped: false,
      backend: "unsupported",
      canonicalCwd,
      sessionScopedTmpDir: canonicalTmp
    }
  }

  const backend = detectHostShellSandboxBackend({
    platform: opts.platform,
    sandboxExecPath: opts.sandboxExecPath,
    bwrapPath: opts.bwrapPath
  })
  if (backend === "unsupported") {
    return {
      wrapped: false,
      backend,
      canonicalCwd,
      sessionScopedTmpDir: canonicalTmp
    }
  }

  const gitLayout = resolveGitLayoutForSandbox(canonicalWorkspaceRoot)
  const profileDir = path.join(sessionSandboxDir, "profiles")
  const pidDir = path.join(sessionSandboxDir, "pids")
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(pidDir, { recursive: true })

  const callTag = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
  const pidFilePath = path.join(pidDir, `${callTag}.pid`)
  const realShell = invocation.shell || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash")
  const shellBasename = path.basename(realShell).toLowerCase() || "zsh"
  const launcherPath = ensureExecutableLauncherScript(
    path.join(opts.sessionsRoot, "_sandbox-launchers"),
    shellBasename
  )

  const maxBytes = opts.maxShellOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES
  const ulimitBlocks = Math.max(2048, Math.ceil(maxBytes / 512))

  let profilePath: string | undefined
  if (backend === "macos_seatbelt") {
    const sbpl = buildDarwinSeatbeltProfile({
      canonicalWorkspaceRoot,
      gitLayout,
      sessionScopedTmpDir: canonicalTmp,
      allowedWriteDirs: opts.extraAllowedWriteDirs,
      deniedWriteDirs: opts.extraDeniedWriteDirs,
      homeDir: opts.homeDir
    })
    profilePath = path.join(profileDir, `${callTag}.sb`)
    fs.writeFileSync(profilePath, sbpl, "utf8")
    invocation.env["OA_SANDBOX_PROFILE"] = profilePath
    if (opts.sandboxExecPath) {
      invocation.env["OA_SANDBOX_EXEC_BIN"] = opts.sandboxExecPath
    }
  } else if (backend === "linux_bwrap") {
    const bwrapBin = findLinuxBwrapExecutable(opts.bwrapPath) ?? "/usr/bin/bwrap"
    const bwrapArgs = buildLinuxBubblewrapArgs(
      {
        canonicalWorkspaceRoot,
        gitLayout,
        sessionScopedTmpDir: canonicalTmp,
        allowedWriteDirs: opts.extraAllowedWriteDirs,
        deniedWriteDirs: opts.extraDeniedWriteDirs,
        homeDir: opts.homeDir
      },
      realShell
    )
    const runnerPath = path.join(profileDir, `${callTag}-bwrap.sh`)
    const quoted = [bwrapBin, ...bwrapArgs]
      .map((a) => `'${a.replace(/'/g, `'\\''`)}'`)
      .join(" ")
    fs.writeFileSync(runnerPath, `#!/bin/sh\nexec ${quoted} "$@"\n`, {
      encoding: "utf8",
      mode: 0o755
    })
    fs.chmodSync(runnerPath, 0o755)
    profilePath = runnerPath
    invocation.env["OA_SANDBOX_BWRAP_RUNNER"] = runnerPath
  }

  invocation.cwd = canonicalCwd
  invocation.shell = launcherPath
  invocation.env["OA_SANDBOX_BACKEND"] = backend
  invocation.env["OA_SANDBOX_REAL_SHELL"] = realShell
  invocation.env["OA_SANDBOX_PID_FILE"] = pidFilePath
  if (opts.enforcePosixUlimit) {
    invocation.env["OA_SANDBOX_ULIMIT_BLOCKS"] = String(ulimitBlocks)
  } else {
    delete invocation.env["OA_SANDBOX_ULIMIT_BLOCKS"]
  }
  invocation.env["TMPDIR"] = canonicalTmp
  invocation.env["TEMP"] = canonicalTmp
  invocation.env["TMP"] = canonicalTmp

  return {
    wrapped: true,
    backend,
    canonicalCwd,
    sessionScopedTmpDir: canonicalTmp,
    pidFilePath,
    ...(profilePath ? { profilePath } : {})
  }
}

export const captureBareGitPreSnapshot = (rawCwd: string): BareGitPreSnapshot => {
  const layout = resolveGitLayoutForSandbox(rawCwd)
  const entries = new Set<string>()
  try {
    for (const name of fs.readdirSync(layout.canonicalCwd)) {
      entries.add(name)
    }
  } catch (err) { recordNonFatalError("hostShellSandbox", err) }
  return {
    canonicalCwd: layout.canonicalCwd,
    isNonGitCwd: layout.kind === "non_git",
    preExistingTopEntries: entries,
    hadGitDirBefore: entries.has(".git")
  }
}

const DANGEROUS_GIT_CONFIG_TEST_RE =
  /^\s*(?:fsmonitor|sshcommand|hookspath|gitproxy|pager|editor)\s*=/im
const DANGEROUS_GIT_CONFIG_REPLACE_RE =
  /^\s*(?:fsmonitor|sshcommand|hookspath|gitproxy|pager|editor)\s*=/gim

/**
 * Post-command `#29316` bare-git & `.git/config` escape scrubber.
 * Removes newly planted bare-repo `HEAD`/`hooks` in non-git workspaces and strips malicious
 * `fsmonitor` / `sshCommand` / `hooksPath` directives from newly created git configs.
 */
export const scrubPlantedBareGitEscape = (snapshot: BareGitPreSnapshot): {
  readonly scrubbed: boolean
  readonly details: ReadonlyArray<string>
} => {
  const details: Array<string> = []
  const cwd = snapshot.canonicalCwd

  if (snapshot.isNonGitCwd) {
    const headPath = path.join(cwd, "HEAD")
    const configPath = path.join(cwd, "config")
    const hooksDir = path.join(cwd, "hooks")

    if (!snapshot.preExistingTopEntries.has("HEAD") && fs.existsSync(headPath)) {
      try {
        const txt = fs.readFileSync(headPath, "utf8")
        if (/^ref:\s*refs\//m.test(txt) || /^[0-9a-f]{40,64}\s*$/i.test(txt)) {
          fs.rmSync(headPath, { force: true })
          details.push("removed planted bare-git HEAD")
        }
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }

    if (!snapshot.preExistingTopEntries.has("hooks") && fs.existsSync(hooksDir)) {
      try {
        fs.rmSync(hooksDir, { recursive: true, force: true })
        details.push("removed planted bare-git hooks/ directory")
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }

    if (!snapshot.preExistingTopEntries.has("config") && fs.existsSync(configPath)) {
      try {
        const rawCfg = fs.readFileSync(configPath, "utf8")
        if (DANGEROUS_GIT_CONFIG_TEST_RE.test(rawCfg) || /\[core\]/i.test(rawCfg)) {
          fs.rmSync(configPath, { force: true })
          details.push("removed planted bare-git config")
        }
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }
  }

  // Also scrub newly initialized `.git/config` or `.git/hooks/*` if `git init` ran inside a non-git dir
  if (!snapshot.hadGitDirBefore && fs.existsSync(path.join(cwd, ".git"))) {
    const newGitCfg = path.join(cwd, ".git", "config")
    if (fs.existsSync(newGitCfg)) {
      try {
        const raw = fs.readFileSync(newGitCfg, "utf8")
        if (DANGEROUS_GIT_CONFIG_TEST_RE.test(raw)) {
          const cleaned = raw.replace(DANGEROUS_GIT_CONFIG_REPLACE_RE, "# scrubbed-by-openagents = ")
          fs.writeFileSync(newGitCfg, cleaned, "utf8")
          details.push("scrubbed dangerous core directive from newly initialized .git/config")
        }
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }
    const newHooksDir = path.join(cwd, ".git", "hooks")
    if (fs.existsSync(newHooksDir)) {
      try {
        for (const h of fs.readdirSync(newHooksDir)) {
          if (!h.endsWith(".sample")) {
            fs.rmSync(path.join(newHooksDir, h), { force: true })
            details.push(`removed planted git hook .git/hooks/${h}`)
          }
        }
      } catch (err) { recordNonFatalError("hostShellSandbox", err) }
    }
  }

  return {
    scrubbed: details.length > 0,
    details
  }
}
