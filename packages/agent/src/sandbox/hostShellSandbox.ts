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
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ByteSize, Effect, FileSystem, Layer, Option, Path, PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePathLayer, NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"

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

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  realPath: (p) =>
    Effect.try({
      try: () => fs.realpathSync.native(p),
      catch: (cause) => toSyncFsError("realPath", p, cause)
    }),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => fs.readdirSync(p),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    }),
  readFileString: (p) =>
    Effect.try({
      try: () => fs.readFileSync(p, "utf8"),
      catch: (cause) => toSyncFsError("readFileString", p, cause)
    }),
  makeDirectory: (p, options) =>
    Effect.try({
      try: () => {
        fs.mkdirSync(p, {
          recursive: options?.recursive ?? false,
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("makeDirectory", p, cause)
    }),
  writeFileString: (p, data, options) =>
    Effect.try({
      try: () => {
        fs.writeFileSync(p, data, {
          encoding: "utf8",
          ...(options?.mode !== undefined ? { mode: options.mode } : {})
        })
      },
      catch: (cause) => toSyncFsError("writeFileString", p, cause)
    }),
  chmod: (p, mode) =>
    Effect.try({
      try: () => {
        fs.chmodSync(p, mode)
      },
      catch: (cause) => toSyncFsError("chmod", p, cause)
    }),
  remove: (p, options) =>
    Effect.try({
      try: () => {
        fs.rmSync(p, {
          recursive: options?.recursive ?? false,
          force: options?.force ?? false
        })
      },
      catch: (cause) => toSyncFsError("remove", p, cause)
    })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  NodePathLayer
)

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))

const runSyncCompat = <A>(
  effect: Effect.Effect<A, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path>
): A => Effect.runSync(effect.pipe(Effect.provide(SyncCompatPersistenceLayer)))

/**
 * Effect-native canonical path resolver (`FileSystem.realPath`),
 * resolving the nearest existing ancestor when leaf directories/files do not exist yet
 * (critical on macOS where `/var` -> `/private/var` and `/tmp` -> `/private/tmp`).
 */
export const resolveCanonicalSandboxPathEffect = (
  rawPath: string
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const abs = pathSvc.resolve(rawPath)
    const direct = yield* fileSys.realPath(abs).pipe(Effect.option)
    if (Option.isSome(direct)) return direct.value
    const missingParts: Array<string> = []
    let cur = abs
    while (true) {
      const parent = pathSvc.dirname(cur)
      if (parent === cur) return abs
      missingParts.unshift(pathSvc.basename(cur))
      cur = parent
      const ancestorReal = yield* fileSys.realPath(cur).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
        Effect.option
      )
      if (Option.isSome(ancestorReal)) {
        return pathSvc.join(ancestorReal.value, ...missingParts)
      }
    }
  })

export const resolveCanonicalSandboxPath = (rawPath: string): string =>
  runSyncCompat(resolveCanonicalSandboxPathEffect(rawPath))

let cachedLinuxBwrapPath: string | null | undefined

const findLinuxBwrapExecutableEffect = (
  overridePath?: string
): Effect.Effect<string | null, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    if (overridePath) {
      return (yield* fsExists(fileSys, overridePath)) ? overridePath : null
    }
    if (cachedLinuxBwrapPath !== undefined) return cachedLinuxBwrapPath
    for (const candidate of ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]) {
      if (yield* fsExists(fileSys, candidate)) {
        cachedLinuxBwrapPath = candidate
        return candidate
      }
    }
    try {
      const found = execFileSync("which", ["bwrap"], { encoding: "utf8", timeout: 1_500 }).trim()
      cachedLinuxBwrapPath = found.length > 0 && (yield* fsExists(fileSys, found)) ? found : null
    } catch {
      cachedLinuxBwrapPath = null
    }
    return cachedLinuxBwrapPath
  })

export const detectHostShellSandboxBackendEffect = (opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
}): Effect.Effect<HostShellSandboxBackend, never, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const plat = opts?.platform ?? process.platform
    if (plat === "darwin") {
      const sbExec = opts?.sandboxExecPath ?? "/usr/bin/sandbox-exec"
      return (yield* fsExists(fileSys, sbExec)) ? "macos_seatbelt" : "unsupported"
    }
    if (plat === "linux") {
      return (yield* findLinuxBwrapExecutableEffect(opts?.bwrapPath)) ? "linux_bwrap" : "unsupported"
    }
    return "unsupported"
  })

export const detectHostShellSandboxBackend = (opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly sandboxExecPath?: string | undefined
  readonly bwrapPath?: string | undefined
}): HostShellSandboxBackend => runSyncCompat(detectHostShellSandboxBackendEffect(opts))

export const resolveGitLayoutForSandboxEffect = (
  rawCwd: string
): Effect.Effect<GitSandboxLayout, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const canonicalCwd = yield* resolveCanonicalSandboxPathEffect(rawCwd)
    const dotGitPath = pathSvc.join(canonicalCwd, ".git")
    const stOpt = yield* fileSys.stat(dotGitPath).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
      Effect.option
    )
    if (Option.isSome(stOpt)) {
      const st = stOpt.value
      if (st.type === "Directory") {
        const canonGit = yield* resolveCanonicalSandboxPathEffect(dotGitPath)
        return {
          kind: "git_repo" as const,
          canonicalCwd,
          repoRoot: canonicalCwd,
          gitDir: canonGit,
          commonGitDir: canonGit
        }
      }
      if (st.type === "File") {
        const rawContentOpt = yield* fileSys.readFileString(dotGitPath).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (Option.isSome(rawContentOpt)) {
          const m = /^gitdir:\s*(.+)$/im.exec(rawContentOpt.value.trim())
          if (m) {
            const resolvedGitDir = yield* resolveCanonicalSandboxPathEffect(
              pathSvc.resolve(canonicalCwd, m[1]!.trim())
            )
            const commondirFile = pathSvc.join(resolvedGitDir, "commondir")
            let commonGitDir = resolvedGitDir
            if (yield* fsExists(fileSys, commondirFile)) {
              const relCommonOpt = yield* fileSys.readFileString(commondirFile).pipe(Effect.option)
              const relCommon = Option.isSome(relCommonOpt) ? relCommonOpt.value.trim() : ""
              if (relCommon) {
                commonGitDir = yield* resolveCanonicalSandboxPathEffect(
                  pathSvc.resolve(resolvedGitDir, relCommon)
                )
              }
            }
            return {
              kind: "git_worktree" as const,
              canonicalCwd,
              repoRoot: canonicalCwd,
              gitDir: resolvedGitDir,
              commonGitDir
            }
          }
        }
      }
    }

    // Climb ancestors to see if `canonicalCwd` is a subdirectory inside an existing git checkout
    let cur = canonicalCwd
    while (true) {
      const parent = pathSvc.dirname(cur)
      if (parent === cur) break
      cur = parent
      const parentGit = pathSvc.join(cur, ".git")
      if (yield* fsExists(fileSys, parentGit)) {
        const parentLayout = yield* resolveGitLayoutForSandboxEffect(cur)
        if (parentLayout.kind !== "non_git") {
          return {
            kind: "git_subdir" as const,
            canonicalCwd,
            repoRoot: parentLayout.repoRoot,
            gitDir: parentLayout.gitDir,
            commonGitDir: parentLayout.commonGitDir
          }
        }
      }
    }

    return {
      kind: "non_git" as const,
      canonicalCwd
    }
  })

export const resolveGitLayoutForSandbox = (rawCwd: string): GitSandboxLayout =>
  runSyncCompat(resolveGitLayoutForSandboxEffect(rawCwd))

const escapeSbplString = (val: string): string =>
  val.replace(/\\/g, "\\\\").replace(/"/g, '\\"')

const isSubpathOrSame = (
  childPath: string,
  parentPath: string,
  sep: string = path.sep
): boolean => {
  if (childPath === parentPath) return true
  const prefix = parentPath.endsWith(sep) ? parentPath : `${parentPath}${sep}`
  return childPath.startsWith(prefix)
}

export const buildSensitiveReadDenyPathsEffect = (
  canonicalWorkspaceRoot: string,
  rawHomeDir = os.homedir()
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const home = yield* resolveCanonicalSandboxPathEffect(rawHomeDir)
    const rawCandidates = [
      pathSvc.join(home, ".ssh"),
      pathSvc.join(home, ".aws"),
      pathSvc.join(home, ".gnupg"),
      pathSvc.join(home, ".config", "gcloud"),
      pathSvc.join(home, "Desktop"),
      pathSvc.join(home, "Documents"),
      pathSvc.join(home, "Downloads"),
      pathSvc.join(home, "Pictures"),
      pathSvc.join(home, "Movies"),
      pathSvc.join(home, "Music"),
      pathSvc.join(home, "Library", "Messages"),
      pathSvc.join(home, "Library", "Mail"),
      pathSvc.join(home, "Library", "Safari")
    ]
    const candidates: Array<string> = []
    for (const c of rawCandidates) {
      candidates.push(yield* resolveCanonicalSandboxPathEffect(c))
    }
    return candidates.filter((denied) => !isSubpathOrSame(canonicalWorkspaceRoot, denied, pathSvc.sep))
  })

export const buildSensitiveReadDenyPaths = (
  canonicalWorkspaceRoot: string,
  rawHomeDir = os.homedir()
): ReadonlyArray<string> =>
  runSyncCompat(buildSensitiveReadDenyPathsEffect(canonicalWorkspaceRoot, rawHomeDir))

export const buildProtectedWriteDenyTargetsEffect = (
  input: BuildHostSandboxProfileInput
): Effect.Effect<
  {
    readonly subpaths: ReadonlyArray<string>
    readonly literals: ReadonlyArray<string>
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const home = yield* resolveCanonicalSandboxPathEffect(input.homeDir ?? os.homedir())
    const ws = input.canonicalWorkspaceRoot
    const deniedResolved: Array<string> = []
    for (const d of input.deniedWriteDirs ?? []) {
      deniedResolved.push(yield* resolveCanonicalSandboxPathEffect(d))
    }
    const subpaths = new Set<string>([
      pathSvc.join(ws, ".git", "hooks"),
      pathSvc.join(ws, ".agents"),
      pathSvc.join(ws, ".opencode"),
      ...deniedResolved
    ])
    const literals = new Set<string>([
      pathSvc.join(home, ".zshrc"),
      pathSvc.join(home, ".zshenv"),
      pathSvc.join(home, ".zprofile"),
      pathSvc.join(home, ".bashrc"),
      pathSvc.join(home, ".bash_profile"),
      pathSvc.join(home, ".profile"),
      pathSvc.join(home, ".gitconfig")
    ])

    const layout = input.gitLayout
    if (layout.gitDir) {
      subpaths.add(pathSvc.join(layout.gitDir, "hooks"))
      literals.add(pathSvc.join(layout.gitDir, "config"))
      literals.add(pathSvc.join(layout.gitDir, "config.lock"))
    }
    if (layout.commonGitDir) {
      subpaths.add(pathSvc.join(layout.commonGitDir, "hooks"))
      literals.add(pathSvc.join(layout.commonGitDir, "config"))
      literals.add(pathSvc.join(layout.commonGitDir, "config.lock"))
    }
    if (layout.repoRoot && layout.repoRoot !== ws) {
      subpaths.add(pathSvc.join(layout.repoRoot, ".agents"))
      subpaths.add(pathSvc.join(layout.repoRoot, ".opencode"))
    }
    if (layout.kind === "git_worktree") {
      literals.add(pathSvc.join(ws, ".git"))
    }

    if (layout.kind === "non_git") {
      if (!(yield* fsExists(fileSys, pathSvc.join(ws, "HEAD")))) {
        literals.add(pathSvc.join(ws, "HEAD"))
      }
      if (!(yield* fsExists(fileSys, pathSvc.join(ws, "config")))) {
        literals.add(pathSvc.join(ws, "config"))
        literals.add(pathSvc.join(ws, "config.lock"))
      }
      if (!(yield* fsExists(fileSys, pathSvc.join(ws, "hooks")))) {
        subpaths.add(pathSvc.join(ws, "hooks"))
      }
    }

    return {
      subpaths: [...subpaths],
      literals: [...literals]
    }
  })

export const buildProtectedWriteDenyTargets = (
  input: BuildHostSandboxProfileInput
): {
  readonly subpaths: ReadonlyArray<string>
  readonly literals: ReadonlyArray<string>
} => runSyncCompat(buildProtectedWriteDenyTargetsEffect(input))

/**
 * Generates a deterministic macOS Seatbelt (`sandbox-exec`) SBPL profile.
 */
export const buildDarwinSeatbeltProfileEffect = (
  input: BuildHostSandboxProfileInput
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const ws = yield* resolveCanonicalSandboxPathEffect(input.canonicalWorkspaceRoot)
    const stmp = yield* resolveCanonicalSandboxPathEffect(input.sessionScopedTmpDir)
    const readDenies = yield* buildSensitiveReadDenyPathsEffect(ws, input.homeDir)
    const writeAllows = new Set<string>([ws, stmp])
    if (input.gitLayout.gitDir) writeAllows.add(input.gitLayout.gitDir)
    if (input.gitLayout.commonGitDir) writeAllows.add(input.gitLayout.commonGitDir)
    for (const extra of input.allowedWriteDirs ?? []) {
      if (extra.trim().length > 0) {
        writeAllows.add(yield* resolveCanonicalSandboxPathEffect(extra))
      }
    }

    const protectedWrites = yield* buildProtectedWriteDenyTargetsEffect({
      ...input,
      canonicalWorkspaceRoot: ws,
      sessionScopedTmpDir: stmp
    })

    const lines: Array<string> = ["(version 1)", "(allow default)"]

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

    lines.push(
      `(allow file-write-create (literal "${escapeSbplString(pathSvc.join(ws, ".git", "hooks"))}"))`
    )
    lines.push('(allow file-write* (regex #"\\.git/hooks/[^/]+\\.sample$"))')

    return `${lines.join("\n")}\n`
  })

export const buildDarwinSeatbeltProfile = (input: BuildHostSandboxProfileInput): string =>
  runSyncCompat(buildDarwinSeatbeltProfileEffect(input))

/**
 * Generates Linux `bubblewrap` (`bwrap`) CLI arguments enforcing equivalent write/read isolation.
 */
export const buildLinuxBubblewrapArgsEffect = (
  input: BuildHostSandboxProfileInput,
  realShell: string
): Effect.Effect<ReadonlyArray<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const ws = yield* resolveCanonicalSandboxPathEffect(input.canonicalWorkspaceRoot)
    const stmp = yield* resolveCanonicalSandboxPathEffect(input.sessionScopedTmpDir)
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
      if (extra.trim().length > 0) writeAllows.add(yield* resolveCanonicalSandboxPathEffect(extra))
    }
    for (const writable of writeAllows) {
      if (yield* fsExists(fileSys, writable)) {
        args.push("--bind", writable, writable)
      }
    }

    for (const readDeny of yield* buildSensitiveReadDenyPathsEffect(ws, input.homeDir)) {
      const stOpt = yield* fileSys.stat(readDeny).pipe(
        Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
        Effect.option
      )
      if (Option.isSome(stOpt) && stOpt.value.type === "Directory") {
        args.push("--tmpfs", readDeny)
      }
    }

    const protectedWrites = yield* buildProtectedWriteDenyTargetsEffect({
      ...input,
      canonicalWorkspaceRoot: ws,
      sessionScopedTmpDir: stmp
    })
    for (const p of [...protectedWrites.subpaths, ...protectedWrites.literals]) {
      if (yield* fsExists(fileSys, p)) {
        args.push("--ro-bind", p, p)
      }
    }

    args.push("--", realShell)
    return args
  })

export const buildLinuxBubblewrapArgs = (
  input: BuildHostSandboxProfileInput,
  realShell: string
): ReadonlyArray<string> => runSyncCompat(buildLinuxBubblewrapArgsEffect(input, realShell))

const ensureExecutableLauncherScriptEffect = (
  launcherDir: string,
  shellBasename: string,
  chmodMode: (p: string, mode: number) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    yield* fileSys.makeDirectory(launcherDir, { recursive: true })
    const safeBase = /^[a-z0-9._-]+$/i.test(shellBasename) ? shellBasename : "zsh"
    const launcherPath = pathSvc.join(launcherDir, safeBase)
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

    const existing = yield* fileSys.readFileString(launcherPath).pipe(Effect.option)
    if (Option.isNone(existing) || existing.value !== script) {
      yield* fileSys.writeFileString(launcherPath, script, { mode: 0o755 })
      yield* chmodMode(launcherPath, 0o755)
    }
    return launcherPath
  })

const defaultChmodMode = (
  p: string,
  mode: number
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    yield* fileSys.chmod(p, mode)
  })

const asyncChmodMode = (
  p: string,
  mode: number
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> =>
  Effect.tryPromise({
    try: () => fsp.chmod(p, mode),
    catch: (cause) => toSyncFsError("chmod", p, cause)
  })

export const wrapShellCreateBeforeInvocationEffect = (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions,
  chmodMode: (
    p: string,
    mode: number
  ) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> = defaultChmodMode
): Effect.Effect<
  WrappedShellInvocationReceipt,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const canonicalCwd = yield* resolveCanonicalSandboxPathEffect(invocation.cwd)
    const rawWs = opts.workspaceRoot
      ? yield* resolveCanonicalSandboxPathEffect(opts.workspaceRoot)
      : canonicalCwd
    const canonicalWorkspaceRoot = isSubpathOrSame(canonicalCwd, rawWs, pathSvc.sep) ? rawWs : canonicalCwd
    const sidSegment =
      (opts.sessionId ?? invocation.env["OPENCODE_SESSION_ID"] ?? "default").replace(
        /[^a-zA-Z0-9._-]/g,
        "_"
      ) || "default"
    const sessionSandboxDir = pathSvc.join(opts.sessionsRoot, sidSegment, "sandbox")
    const sessionScopedTmpDir = pathSvc.join(sessionSandboxDir, "tmp")
    yield* fileSys.makeDirectory(sessionScopedTmpDir, { recursive: true })
    const canonicalTmp = yield* resolveCanonicalSandboxPathEffect(sessionScopedTmpDir)

    if (!opts.enabled) {
      return {
        wrapped: false,
        backend: "unsupported" as const,
        canonicalCwd,
        sessionScopedTmpDir: canonicalTmp
      }
    }

    const backend = yield* detectHostShellSandboxBackendEffect({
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

    const gitLayout = yield* resolveGitLayoutForSandboxEffect(canonicalWorkspaceRoot)
    const profileDir = pathSvc.join(sessionSandboxDir, "profiles")
    const pidDir = pathSvc.join(sessionSandboxDir, "pids")
    yield* fileSys.makeDirectory(profileDir, { recursive: true })
    yield* fileSys.makeDirectory(pidDir, { recursive: true })

    const callTag = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`
    const pidFilePath = pathSvc.join(pidDir, `${callTag}.pid`)
    const realShell = invocation.shell || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash")
    const shellBasename = pathSvc.basename(realShell).toLowerCase() || "zsh"
    const launcherPath = yield* ensureExecutableLauncherScriptEffect(
      pathSvc.join(opts.sessionsRoot, "_sandbox-launchers"),
      shellBasename,
      chmodMode
    )

    const maxBytes = opts.maxShellOutputBytes ?? DEFAULT_MAX_SHELL_OUTPUT_BYTES
    const ulimitBlocks = Math.max(2048, Math.ceil(maxBytes / 512))

    let profilePath: string | undefined
    if (backend === "macos_seatbelt") {
      const sbpl = yield* buildDarwinSeatbeltProfileEffect({
        canonicalWorkspaceRoot,
        gitLayout,
        sessionScopedTmpDir: canonicalTmp,
        allowedWriteDirs: opts.extraAllowedWriteDirs,
        deniedWriteDirs: opts.extraDeniedWriteDirs,
        homeDir: opts.homeDir
      })
      profilePath = pathSvc.join(profileDir, `${callTag}.sb`)
      yield* fileSys.writeFileString(profilePath, sbpl)
      invocation.env["OA_SANDBOX_PROFILE"] = profilePath
      if (opts.sandboxExecPath) {
        invocation.env["OA_SANDBOX_EXEC_BIN"] = opts.sandboxExecPath
      }
    } else if (backend === "linux_bwrap") {
      const bwrapBin = (yield* findLinuxBwrapExecutableEffect(opts.bwrapPath)) ?? "/usr/bin/bwrap"
      const bwrapArgs = yield* buildLinuxBubblewrapArgsEffect(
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
      const runnerPath = pathSvc.join(profileDir, `${callTag}-bwrap.sh`)
      const quoted = [bwrapBin, ...bwrapArgs]
        .map((a) => `'${a.replace(/'/g, `'\\''`)}'`)
        .join(" ")
      yield* fileSys.writeFileString(runnerPath, `#!/bin/sh\nexec ${quoted} "$@"\n`, {
        mode: 0o755
      })
      yield* chmodMode(runnerPath, 0o755)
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
    invocation.env["TMPPREFIX"] = pathSvc.join(canonicalTmp, "zsh")

    return {
      wrapped: true,
      backend,
      canonicalCwd,
      sessionScopedTmpDir: canonicalTmp,
      pidFilePath,
      ...(profilePath ? { profilePath } : {})
    }
  })

const HOST_SANDBOX_WRITE_DENIAL_RE =
  /Operation not permitted|Read-only file system|Permission denied|Failure writing output to destination|can't create temp file|cannot create temp file/i

export const isHostSandboxWriteDenialOutput = (output: string): boolean =>
  HOST_SANDBOX_WRITE_DENIAL_RE.test(output)

export const formatHostSandboxDenialNote = (receipt: WrappedShellInvocationReceipt): string =>
  `[host sandbox (${receipt.backend})] Blocked by OS sandbox policy (writes confined to ${receipt.canonicalCwd} and $TMPDIR (${receipt.sessionScopedTmpDir}); use $TMPDIR instead of /tmp; sensitive home paths denied).`

export const wrapShellCreateBeforeInvocationAsync = (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions
): Promise<WrappedShellInvocationReceipt> =>
  Effect.runPromise(
    wrapShellCreateBeforeInvocationEffect(invocation, opts, asyncChmodMode).pipe(
      Effect.provide(NodePersistenceLayer)
    )
  )

export const wrapShellCreateBeforeInvocation = (
  invocation: {
    command: string
    cwd: string
    timeout: number
    shell: string
    env: Record<string, string | undefined>
  },
  opts: WrapShellInvocationOptions
): WrappedShellInvocationReceipt =>
  runSyncCompat(wrapShellCreateBeforeInvocationEffect(invocation, opts))

export const captureBareGitPreSnapshotEffect = (
  rawCwd: string
): Effect.Effect<BareGitPreSnapshot, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const layout = yield* resolveGitLayoutForSandboxEffect(rawCwd)
    const entries = new Set<string>()
    const dirEntries = yield* fileSys.readDirectory(layout.canonicalCwd).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
      Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
    )
    for (const name of dirEntries) {
      entries.add(name)
    }
    return {
      canonicalCwd: layout.canonicalCwd,
      isNonGitCwd: layout.kind === "non_git",
      preExistingTopEntries: entries,
      hadGitDirBefore: entries.has(".git")
    }
  })

export const captureBareGitPreSnapshot = (rawCwd: string): BareGitPreSnapshot =>
  runSyncCompat(captureBareGitPreSnapshotEffect(rawCwd))

const DANGEROUS_GIT_CONFIG_TEST_RE =
  /^\s*(?:fsmonitor|sshcommand|hookspath|gitproxy|pager|editor)\s*=/im
const DANGEROUS_GIT_CONFIG_REPLACE_RE =
  /^\s*(?:fsmonitor|sshcommand|hookspath|gitproxy|pager|editor)\s*=/gim

/**
 * Effect-native post-command `#29316` bare-git & `.git/config` escape scrubber.
 */
export const scrubPlantedBareGitEscapeEffect = (
  snapshot: BareGitPreSnapshot
): Effect.Effect<
  {
    readonly scrubbed: boolean
    readonly details: ReadonlyArray<string>
  },
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const details: Array<string> = []
    const cwd = snapshot.canonicalCwd

    if (snapshot.isNonGitCwd) {
      const headPath = pathSvc.join(cwd, "HEAD")
      const configPath = pathSvc.join(cwd, "config")
      const hooksDir = pathSvc.join(cwd, "hooks")

      if (!snapshot.preExistingTopEntries.has("HEAD") && (yield* fsExists(fileSys, headPath))) {
        const txtOpt = yield* fileSys.readFileString(headPath).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (
          Option.isSome(txtOpt) &&
          (/^ref:\s*refs\//m.test(txtOpt.value) || /^[0-9a-f]{40,64}\s*$/i.test(txtOpt.value))
        ) {
          const rmRes = yield* fileSys.remove(headPath, { force: true }).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
            Effect.option
          )
          if (Option.isSome(rmRes)) details.push("removed planted bare-git HEAD")
        }
      }

      if (!snapshot.preExistingTopEntries.has("hooks") && (yield* fsExists(fileSys, hooksDir))) {
        const rmRes = yield* fileSys.remove(hooksDir, { recursive: true, force: true }).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (Option.isSome(rmRes)) details.push("removed planted bare-git hooks/ directory")
      }

      if (!snapshot.preExistingTopEntries.has("config") && (yield* fsExists(fileSys, configPath))) {
        const rawCfgOpt = yield* fileSys.readFileString(configPath).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (
          Option.isSome(rawCfgOpt) &&
          (DANGEROUS_GIT_CONFIG_TEST_RE.test(rawCfgOpt.value) || /\[core\]/i.test(rawCfgOpt.value))
        ) {
          const rmRes = yield* fileSys.remove(configPath, { force: true }).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
            Effect.option
          )
          if (Option.isSome(rmRes)) details.push("removed planted bare-git config")
        }
      }
    }

    // Also scrub newly initialized `.git/config` or `.git/hooks/*` if `git init` ran inside a non-git dir
    if (!snapshot.hadGitDirBefore && (yield* fsExists(fileSys, pathSvc.join(cwd, ".git")))) {
      const newGitCfg = pathSvc.join(cwd, ".git", "config")
      if (yield* fsExists(fileSys, newGitCfg)) {
        const rawOpt = yield* fileSys.readFileString(newGitCfg).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.option
        )
        if (Option.isSome(rawOpt) && DANGEROUS_GIT_CONFIG_TEST_RE.test(rawOpt.value)) {
          const cleaned = rawOpt.value.replace(
            DANGEROUS_GIT_CONFIG_REPLACE_RE,
            "# scrubbed-by-openagents = "
          )
          const wrRes = yield* fileSys.writeFileString(newGitCfg, cleaned).pipe(
            Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
            Effect.option
          )
          if (Option.isSome(wrRes)) {
            details.push("scrubbed dangerous core directive from newly initialized .git/config")
          }
        }
      }
      const newHooksDir = pathSvc.join(cwd, ".git", "hooks")
      if (yield* fsExists(fileSys, newHooksDir)) {
        const hooks = yield* fileSys.readDirectory(newHooksDir).pipe(
          Effect.tapError((err) => Effect.sync(() => recordNonFatalError("hostShellSandbox", err))),
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>)
        )
        for (const h of hooks) {
          if (!h.endsWith(".sample")) {
            const rmRes = yield* fileSys.remove(pathSvc.join(newHooksDir, h), { force: true }).pipe(
              Effect.tapError((err) =>
                Effect.sync(() => recordNonFatalError("hostShellSandbox", err))
              ),
              Effect.option
            )
            if (Option.isSome(rmRes)) {
              details.push(`removed planted git hook .git/hooks/${h}`)
            }
          }
        }
      }
    }

    return {
      scrubbed: details.length > 0,
      details
    }
  })

export const scrubPlantedBareGitEscape = (snapshot: BareGitPreSnapshot): {
  readonly scrubbed: boolean
  readonly details: ReadonlyArray<string>
} => runSyncCompat(scrubPlantedBareGitEscapeEffect(snapshot))
